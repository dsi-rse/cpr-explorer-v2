import React from "react";
import ReactDOM from "react-dom/client";
import createTheme from "@mui/material/styles/createTheme";
import ThemeProvider from "@mui/material/styles/ThemeProvider";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import "./index.css";
import { getDb } from "./utils/db";
import { page } from "./utils/queryParams";
import { END_YEAR, PREVIEW, START_YEAR, VERSION, loadManifest } from "./manifest";

export const theme = createTheme({
  // primary accent color rgb((96, 158, 66)
  palette: {
    primary: {
      main: "#557794",
    },
    secondary: {
      main: "#609E42",
    },
  },
  typography: {
    fontFamily: [
      "Rubik",
      "Arial",
      "sans-serif",
      '"Apple Color Emoji"',
      '"Segoe UI Emoji"',
      '"Segoe UI Symbol"',
    ].join(","),
  },
  components: {
    MuiButton: {
      styleOverrides: {
        root: ({ ownerState }) => ({
          ...ownerState,
          textTransform: "none",
          }),
      }
    },
    MuiFormControlLabel: {
      styleOverrides: {
        root: {
          '& .MuiCheckbox-root + .MuiFormControlLabel-label': {
            fontSize: '0.75rem'
          },
        },
      },
    },
    MuiTypography: {
      styleOverrides: {
        root: ({ ownerState }) => ({
          ...(ownerState.component === 'p' && {
            fontSize: '0.75rem'
          }),
        }),
      },
    },
    // listitem
    MuiListItem: {
      styleOverrides: {
        root: {
          padding: 0,
          margin: 0,
          fontSize: "0.75rem"
        },
      },
    },
  },
});

// fetch the DuckDB wasm while the page settles, so the first query doesn't wait for it
(window.requestIdleCallback ?? setTimeout)(() => getDb().catch(() => {}));

const root = ReactDOM.createRoot(document.getElementById("explorer-app-root")!);
const render = (node: React.ReactNode) =>
  root.render(
    <React.StrictMode>
      <ThemeProvider theme={theme}>{node}</ThemeProvider>
    </React.StrictMode>
  );

loadManifest()
  // import the page after the manifest: the config modules read the years when they're first evaluated
  .then(() =>
    page === "validation"
      ? import("./components/Validation").then((m) => m.Validation)
      : page === "calpip"
        ? import("./components/CalpipQuery").then((m) => m.CalpipQuery)
        : import("./App").then((m) => m.default)
  )
  .then((Page) =>
    render(
      <>
        {PREVIEW && (
          <Alert severity="info" sx={{ position: "fixed", bottom: 8, left: 8, zIndex: 2000 }}>
            Previewing data version {VERSION} (years {START_YEAR}–{END_YEAR})
          </Alert>
        )}
        <Page />
      </>
    )
  )
  .catch((e) => {
    console.error(e);
    render(
      <Alert
        variant="outlined"
        severity="error"
        sx={{ m: 2 }}
        action={
          <Button color="inherit" size="small" onClick={() => location.reload()}>
            Reload
          </Button>
        }
      >
        Error loading data. Check your connection and reload the page.
      </Alert>
    );
  });
