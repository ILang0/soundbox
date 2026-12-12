// Reads strumming arrows out of the HTML that comes along when a chord sheet is
// copied from Ultimate Guitar. Their page draws each stroke with a CSS class on a
// grid cell, so the plain-text copy loses the arrows but the HTML copy keeps them.
//
// The class names are build hashes (checked December 2026) and will change when
// the site is rebuilt. When none of the known names are present, strokes are
// inferred from the grid's shape instead: the strumming hand alternates, so
// down-strokes only sit on even cells and up-strokes on odd ones. If that finds
// nothing either, the grid comes back unmarked for the player to fill in.

export type Stroke = '-' | 'd' | 'u' | 'x' | 'p'; // none, down, up, muted hit, pause
export type StrokeMark = '.' | '>' | 'm'; // none, accent, palm-muted

export interface ImportedGrid {
  counts: string[]; // "1", "", "&", "" … one per cell; unlabelled cells are in-between 16ths
  strokes: string; // one Stroke per cell
  marks: string; // one StrokeMark per cell
}

const STROKE_CLASSES: Record<string, Stroke> = { iFOU6: 'd', _8p1vU: 'u', j8OV8: 'x', '-Oz9i': 'p' };
const MARK_CLASSES: Record<string, StrokeMark> = { t1cAr: '>', yjnjL: 'm' };
const COUNT_RE = /^(1[0-6]|[1-9]|&|\+|e|a)$/i;

const cellText = (cell: Element) => cell.textContent?.trim() ?? '';

// A strumming grid is an element whose children are all cells: each one empty or
// a single count, with "&" among them (which rules out page numbers and the like).
function isGrid(el: Element): boolean {
  const texts = [...el.children].map(cellText);
  return texts.length >= 4 && texts.every((t) => t === '' || COUNT_RE.test(t)) && texts.some((t) => t === '&' || t === '+') && texts.some((t) => /\d/.test(t));
}

type StrokeReader = (cell: Element) => Stroke;

function knownStrokes(cell: Element): Stroke {
  for (const name of cell.classList) if (name in STROKE_CLASSES) return STROKE_CLASSES[name];
  return '-';
}

function inferredStrokes(grids: Element[][]): StrokeReader {
  const stats = new Map<string, { total: number; even: number; labelled: number }>();
  let cells = 0;
  let labelledCells = 0;
  for (const grid of grids) {
    grid.forEach((cell, i) => {
      cells++;
      const labelled = cellText(cell) !== '';
      if (labelled) labelledCells++;
      for (const name of cell.classList) {
        const s = stats.get(name) ?? { total: 0, even: 0, labelled: 0 };
        s.total++;
        if (i % 2 === 0) s.even++;
        if (labelled) s.labelled++;
        stats.set(name, s);
      }
    });
  }
  const downs = new Set<string>();
  const ups = new Set<string>();
  for (const [name, s] of stats) {
    if (s.total === cells) continue; // on every cell: layout
    if (s.total === labelledCells && s.labelled === labelledCells) continue; // on exactly the labelled cells: label styling
    if (s.even === s.total) downs.add(name);
    else if (s.even === 0) ups.add(name);
  }
  return (cell) => {
    const names = [...cell.classList];
    return names.some((n) => downs.has(n)) ? 'd' : names.some((n) => ups.has(n)) ? 'u' : '-';
  };
}

// Every strumming grid in the copied HTML, in page order. DOMParser builds an
// inert document: nothing in the pasted markup runs or loads.
export function strumGridsFromHtml(html: string): ImportedGrid[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const grids = [...doc.body.querySelectorAll('*')].filter(isGrid).map((el) => [...el.children]);
  if (!grids.length) return [];

  const namesKnown = grids.flat().some((cell) => [...cell.classList].some((n) => n in STROKE_CLASSES));
  const strokeOf = namesKnown ? knownStrokes : inferredStrokes(grids);
  return grids.map((cells) => {
    const grid: ImportedGrid = {
      counts: cells.map(cellText),
      strokes: cells.map(strokeOf).join(''),
      marks: cells.map((cell) => [...cell.classList].map((n) => MARK_CLASSES[n]).find(Boolean) ?? '.').join(''),
    };
    // A selection that stops at the end of a grid loses its last, unlabelled cell
    // (the browser trims trailing empty elements). Put an empty one back so the
    // grid keeps its shape; whatever stroke was on it is gone.
    if (grid.counts.length % 2 === 1 && grid.counts[grid.counts.length - 1] !== '') {
      grid.counts.push('');
      grid.strokes += '-';
      grid.marks += '.';
    }
    return grid;
  });
}
