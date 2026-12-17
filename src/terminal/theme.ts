// Knossos colors shared with Nekyia. Leave the canvas to the terminal theme.
const rich = () => /^(truecolor|24bit)$/iu.test(process.env.COLORTERM ?? '');
function style(ansi: string, rgb: string) {
  return (text: string) =>
    !text || process.env.NO_COLOR !== undefined
      ? text
      : '\x1b[' + (rich() ? rgb : ansi) + 'm' + text + '\x1b[0m';
}
export const heading = style('1;92', '1;38;2;59;255;158');
export const accent = style('92', '38;2;59;255;158');
export const secondary = style('95', '38;2;184;168;255');
export const muted = style('2', '2');
export const divider = style('2', '38;2;76;95;100');
export const warning = style('1;33', '1;33');
export const highlight = style('1;92', '1;38;2;237;243;246;48;2;22;53;45');
// The Argos 6 pane's colours: connection chips, the status badge, the open tab, figures and outcomes.
export const chip = style('46;30', '38;2;159;211;208;48;2;38;50;56');
export const badge = style('42;30', '38;2;255;255;255;48;2;47;122;69');
export const tab = style('44;97', '38;2;255;255;255;48;2;36;80;122');
export const number = style('1;94', '1;38;2;106;167;255');
export const good = style('32', '38;2;95;191;119');
export const bad = style('31', '38;2;239;107;107');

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
