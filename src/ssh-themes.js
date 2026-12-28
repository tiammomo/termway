const midnight = {
  background: '#111624', foreground: '#e2e8f8', selectionBackground: '#424d76', cursor: '#9bafff',
  black: '#252c3c', red: '#ff8197', green: '#45d3a0', yellow: '#f1c572', blue: '#709dff',
  magenta: '#8e86fd', cyan: '#6cd8ef', white: '#c6d1e9',
  brightBlack: '#8592ad', brightRed: '#ff9ca0', brightGreen: '#62e4ad', brightYellow: '#f9d592',
  brightBlue: '#78acff', brightMagenta: '#c59cff', brightCyan: '#71ddf5', brightWhite: '#f6f8ff',
}
export const palettes = {
  midnight: { label: '深海', colors: midnight },
  grove: {
    label: '松林',
    colors: {
      ...midnight, background: '#09221f', foreground: '#dbf4ef', selectionBackground: '#29564d',
      cursor: '#79efd7', green: '#70dcb8', brightGreen: '#93f3ba', brightBlue: '#79e3fa',
      brightCyan: '#ecc780', brightBlack: '#85a7a5', cyan: '#8bd0f9', magenta: '#f499d2',
    },
  },
  daylight: {
    label: '晨光',
    colors: {
      background: '#fbfcff', foreground: '#1f2d47', selectionBackground: '#c3d9ff', cursor: '#3043af',
      black: '#1b2435', red: '#ac314c', green: '#00795c', yellow: '#956510', blue: '#2352ad',
      magenta: '#823fbe', cyan: '#157387', white: '#566687', brightBlack: '#63738c',
      brightRed: '#b52a46', brightGreen: '#007452', brightYellow: '#9e510a',
      brightBlue: '#1752b1', brightMagenta: '#8342ac', brightCyan: '#086783', brightWhite: '#364563',
    },
  },
}

export function preferences(input, compact = false) {
  const value = input && typeof input === 'object' ? input : {}
  const valid = (key, allowed, fallback) => allowed.includes(value[key]) ? value[key] : fallback
  return {
    theme: valid('theme', Object.keys(palettes), 'midnight'),
    fontSize: Number.isInteger(value.fontSize) && value.fontSize >= 10 && value.fontSize <= 24
      ? value.fontSize : (compact ? 12 : 14),
    lineHeight: valid('lineHeight', [1, 1.2, 1.4, 1.6], 1.4),
    scrollback: valid('scrollback', [0, 1000, 5000, 10000, 20000], 5000),
    cursorStyle: valid('cursorStyle', ['block', 'bar', 'underline'], 'block'),
    cursorBlink: value.cursorBlink !== false,
    shortcuts: value.shortcuts !== false,
  }
}

export function xtermOptions(settings) {
  const { theme, fontSize, lineHeight, scrollback, cursorStyle, cursorBlink } = settings
  return {
    theme: { ...palettes[theme].colors },
    fontSize, lineHeight, scrollback, cursorStyle, cursorBlink,
  }
}
