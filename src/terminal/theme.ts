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
