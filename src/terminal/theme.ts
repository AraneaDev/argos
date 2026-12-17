// The pane leads: each role takes the Claude Code theme colour the pane gives it
// (plugin/hooks/lib/roles.ts), at its value in Claude's default dark theme. A terminal
// without truecolor gets the nearest 256-colour index. Leave the canvas to the terminal theme.
const rich = () => /^(truecolor|24bit)$/iu.test(process.env.COLORTERM ?? '');
type Colour = { rgb: string; index: number };
const claude = {
  claude: { rgb: '215;119;87', index: 173 },
  suggestion: { rgb: '177;185;249', index: 147 },
  inactive: { rgb: '153;153;153', index: 246 },
  subtle: { rgb: '80;80;80', index: 239 },
  warning: { rgb: '255;193;7', index: 214 },
  success: { rgb: '78;186;101', index: 71 },
  error: { rgb: '255;107;128', index: 204 },
  inverseText: { rgb: '0;0;0', index: 16 },
  userMessageBackground: { rgb: '55;55;55', index: 237 },
  professionalBlue: { rgb: '106;155;204', index: 74 },
} satisfies Record<string, Colour>;
function code(colour: Colour, layer: 38 | 48) {
  return rich() ? layer + ';2;' + colour.rgb : layer + ';5;' + colour.index;
}
function style(fg?: Colour, options: { bold?: boolean; dim?: boolean; bg?: Colour } = {}) {
  return (text: string) => {
    if (!text || process.env.NO_COLOR !== undefined) return text;
    const parts = [
      ...(options.bold ? ['1'] : []),
      ...(options.dim ? ['2'] : []),
      ...(fg ? [code(fg, 38)] : []),
      ...(options.bg ? [code(options.bg, 48)] : []),
    ];
    return parts.length ? '\x1b[' + parts.join(';') + 'm' + text + '\x1b[0m' : text;
  };
}
export const heading = style(claude.claude, { bold: true });
export const accent = style(claude.suggestion);
export const secondary = style(claude.inactive);
export const muted = style(undefined, { dim: true });
export const divider = style(claude.subtle);
export const warning = style(claude.warning);
export const highlight = style(claude.suggestion, { bold: true, bg: claude.userMessageBackground });
export const chip = style(claude.inactive, { bg: claude.userMessageBackground });
export const badge = style(claude.inverseText, { bg: claude.success });
export const tab = style(claude.inverseText, { bold: true, bg: claude.suggestion });
export const number = style(claude.professionalBlue, { bold: true });
export const good = style(claude.success);
export const bad = style(claude.error);

/** Only style fixed shortcut lists. User text and reviewed input stay literal. */
export function keyHint(text: string) {
  return text
    .split(/( {2,}| · | \/ )/u)
    .map((part) => {
      const split = part.indexOf(' ');
      return split < 0 ? accent(part) : accent(part.slice(0, split)) + muted(part.slice(split));
    })
    .join('');
}
