/**
 * Related on/off SVG symbols for the symbol-morph toggles.
 *
 * Paths are stroke-only 24×24 drawings, in the same visual language as the app's other inline icons.
 * The web equivalent of the reference's magic replace is a scale/rotate cross-morph between the
 * two paths; with reduced motion the component keeps just the opacity change.
 */
export const TOGGLE_SYMBOLS = {
  continue: {
    on: "M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    off: "M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3.2 3.8M6.3 7.5A17 17 0 0 0 2.5 12s3.5 6 9.5 6c1.4 0 2.7-.3 3.8-.8",
  },
  stackPanes: {
    on: "M4 4h16v6H4zM4 14h16v6H4z",
    off: "M4 4h6v16H4zM14 4h6v16h-6z",
  },
  whatsNew: {
    on: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z",
    off: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM4 4l16 16",
  },
  pauseHistory: {
    on: "M9 5v14M15 5v14",
    off: "M8 5l11 7-11 7z",
  },
  tapZones: {
    on: "M9 12V5.5a1.5 1.5 0 0 1 3 0V11m0-.5a1.5 1.5 0 0 1 3 0V12m0-.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-3l-2-3a1.5 1.5 0 0 1 2.4-1.8L9 15",
    off: "M3 3l18 18M9 12V5.5a1.5 1.5 0 0 1 3 0V11m0-.5a1.5 1.5 0 0 1 3 0V12m0-.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-3l-2-3a1.5 1.5 0 0 1 2.4-1.8L9 15",
  },
  continueNext: {
    on: "M5 5l9 7-9 7zM18 5v14",
    off: "M7 7h10v10H7z",
  },
  keepAwake: {
    on: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
    off: "M20 15.5A8 8 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5z",
  },
  maximizeSpace: {
    on: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5M9 4 4 9M15 4l5 5M9 20l-5-5M15 20l5-5",
    off: "M4 4l6 6M10 4H4v6M20 4l-6 6M14 4h6v6M4 20l6-6M10 20H4v-6M20 20l-6-6M14 20h6v-6",
  },
  cacheImages: {
    on: "M4 5h16v14H4zM4 15l4.5-4.5L14 16M15 5.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
    off: "M4 5h16v14H4zM4 15l4.5-4.5L14 16M3 3l18 18",
  },
  keepOnAdd: {
    on: "M12 4v11m0 0 4-4m-4 4-4-4M5 20h14",
    off: "M12 4v11m0 0 4-4m-4 4-4-4M5 20h14M4 4l16 16",
  },
  accentEdges: {
    on: "M4 4h16v16H4zM7 7h10v10H7z",
    off: "M4 4h16v16H4zM4 4l16 16",
  },
  glassPanels: {
    on: "M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5",
    off: "M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5M3 3l18 18",
  },
  animate: {
    on: "M12 3l1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5zM5 15l.8 2.2L8 18l-2.2.8L5 21l-.8-2.2L2 18l2.2-.8zM19 14l.6 1.7L21 16l-1.4.6L19 18l-.6-1.4L17 16l1.4-.3z",
    off: "M12 3l1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5zM4 4l16 16",
  },
  pageTurn: {
    on: "M6 4h9l4 4v12H6zM15 4v4h4M9 13c2-1 4-1 6 0M13 11l2 2-2 2",
    off: "M6 4h9l4 4v12H6zM15 4v4h4M9 13h6",
  },
} as const;

export type ToggleSymbol = keyof typeof TOGGLE_SYMBOLS;
