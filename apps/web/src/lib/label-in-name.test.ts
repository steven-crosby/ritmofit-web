// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { labelInNameMismatches, labelInNameReport } from './label-in-name.js';

function report(html: string) {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  try {
    return labelInNameReport(root);
  } finally {
    root.remove();
  }
}

function mismatches(html: string): string[] {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  try {
    return labelInNameMismatches(root);
  } finally {
    root.remove();
  }
}

/** A clean result that also proves the checker compared `compared` controls, not zero. */
function expectClean(html: string, compared: number) {
  const r = report(html);
  expect(r.compared).toBe(compared);
  expect(r.mismatches).toEqual([]);
}

describe('labelInNameMismatches (WCAG 2.5.3 Label in Name)', () => {
  it('flags a name that leaves out the visible text', () => {
    expect(mismatches('<button aria-label="Go">Delete</button>')).toHaveLength(1);
    expect(mismatches('<button aria-label="Open Ride 1">Ride 1 Cycle</button>')).toHaveLength(1);
  });

  it('accepts a name that starts with or contains the visible text', () => {
    expectClean('<button aria-label="Delete — Ride 1">Delete</button>', 1);
    expectClean('<button aria-label="Rehearsal view — Ride 1">Rehearsal view</button>', 1);
    expectClean('<button aria-label="Open Ride 1">Ride 1</button>', 1);
    expectClean('<button aria-label="Start from the Cycle template">Cycle</button>', 1);
  });

  it('matches whole words, not substrings of a word', () => {
    // "art" sits inside "Start" but is not a word of it.
    expect(mismatches('<button aria-label="Start class">Art</button>')).toHaveLength(1);
    expect(mismatches('<button aria-label="Restart">Start</button>')).toHaveLength(1);
    expect(mismatches('<button aria-label="Ride 10">Ride 1</button>')).toHaveLength(1);
    // A whole word anywhere in the name, and a run of words in order, still match.
    expectClean('<button aria-label="Start class now">Start</button>', 1);
    expectClean('<button aria-label="Now: start class">Start class</button>', 1);
    // Words out of order are not the visible text.
    expect(mismatches('<button aria-label="Class start">Start class</button>')).toHaveLength(1);
    // Non-Latin letters and digits are words too.
    expectClean('<button aria-label="Café öffnen">Café</button>', 1);
    expect(mismatches('<button aria-label="Cafés">Café</button>')).toHaveLength(1);
  });

  it('ignores case, punctuation and decorative content hidden from assistive technology', () => {
    expectClean('<button aria-label="Delete — Ride 1"><svg></svg>DELETE</button>', 1);
    expect(
      mismatches(
        '<button aria-label="More actions — Ride 1"><span aria-hidden="true">⋯</span></button>',
      ),
    ).toEqual([]);
    expect(
      mismatches('<button aria-label="Close"><span aria-hidden="true">×</span></button>'),
    ).toEqual([]);
  });

  it('skips controls named from their own content', () => {
    const r = report('<button>Create</button><a href="/x">Go to Recents</a>');
    expect(r).toEqual({ controls: 2, compared: 0, mismatches: [] });
  });

  it('reads aria-labelledby names', () => {
    expect(
      mismatches('<span id="n">Warm-up ride</span><button aria-labelledby="n">Delete</button>'),
    ).toHaveLength(1);
    expectClean('<span id="n">Delete ride</span><button aria-labelledby="n">Delete</button>', 1);
  });

  it('counts the controls it checked, so a clean result can be shown to be non-empty', () => {
    expect(report('<p>No controls here</p>')).toEqual({ controls: 0, compared: 0, mismatches: [] });
    expect(
      report(
        '<button aria-label="Delete ride">Delete</button><button aria-label="Go">Delete</button>' +
          '<button>Plain</button><button aria-label="Icon only"><svg></svg></button>',
      ),
    ).toEqual({
      controls: 4,
      compared: 2,
      mismatches: ['button "Go" does not contain its visible text "delete"'],
    });
  });

  it('reads past comment nodes inside a control without treating them as elements', () => {
    expectClean('<button aria-label="Delete ride"><!-- icon -->Delete<!-- end --></button>', 1);
    expect(mismatches('<button aria-label="Go"><!-- icon -->Delete</button>')).toHaveLength(1);
    // A comment is the only content: nothing visible to compare.
    const r = report('<button aria-label="Close"><!-- icon --></button>');
    expect(r).toEqual({ controls: 1, compared: 0, mismatches: [] });
  });

  it('never flags form fields: their value or label is not content inside the control', () => {
    const r = report(
      '<input aria-label="Search songs" value="Art">' +
        '<textarea aria-label="Notes">Art</textarea>' +
        '<select aria-label="Sort"><option>Newest</option></select>' +
        '<input type="hidden" aria-label="x">',
    );
    expect(r).toEqual({ controls: 3, compared: 0, mismatches: [] });
  });
});
