"""Local journal compatibility for the response lifecycle."""
from contextlib import contextmanager
import json
import sqlite3
from typing import ContextManager, Protocol

from frostwatch.policy import canonical


class Journal(Protocol):
    def transaction(self) -> ContextManager: ...
    def load(self, incident_id: str) -> dict: ...
    def save(self, record: dict) -> None: ...
    def active_incidents(self) -> list[str]: ...


class SQLiteJournal:
    def __init__(self, connection: sqlite3.Connection, workload_id: str):
        self.connection, self.workload_id = connection, workload_id
        with connection:
            connection.execute("""CREATE TABLE IF NOT EXISTS mitigations (
                incident_id TEXT PRIMARY KEY, workload_id TEXT NOT NULL, active INTEGER NOT NULL, document TEXT NOT NULL
            )""")
            connection.execute("""CREATE UNIQUE INDEX IF NOT EXISTS mitigation_active_workload
                                 ON mitigations(workload_id) WHERE active = 1""")

    @contextmanager
    def transaction(self):
        with self.connection:
            self.connection.execute("BEGIN IMMEDIATE")
            yield

    def load(self, incident_id: str) -> dict:
        row = self.connection.execute("SELECT document FROM mitigations WHERE incident_id = ? AND workload_id = ?",
                                      (incident_id, self.workload_id)).fetchone()
        if row is None:
            raise KeyError(incident_id)
        return json.loads(row[0])

    def save(self, record: dict) -> None:
        incident = record["incident"]
        self.connection.execute("""INSERT INTO mitigations VALUES (?, ?, ?, ?)
            ON CONFLICT(incident_id) DO UPDATE SET active = excluded.active, document = excluded.document""",
            (incident["incident_id"], self.workload_id, record["active"], canonical(record)))

    def active_incidents(self) -> list[str]:
        return [row[0] for row in self.connection.execute(
            "SELECT incident_id FROM mitigations WHERE workload_id = ? AND active = 1", (self.workload_id,))]
