/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        serif: ['"Newsreader"', "Georgia", "Cambria", "serif"],
        sans: ['"Plus Jakarta Sans"', "system-ui", "-apple-system", "sans-serif"],
      },
      colors: {
        snow: "#FAF8F5",
        linen: "#F2EFE9",
        spruce: "#17322C",
        spruceDark: "#102420",
        cranberry: "#9E3A32",
        slateInk: "#1B2324",
        mutedInk: "#5B6567",
        hairline: "#E5E0D8",
      },
    },
  },
  plugins: [],
};
