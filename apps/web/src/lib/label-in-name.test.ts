// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { labelInNameMismatches } from './label-in-name.js';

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

describe('labelInNameMismatches (WCAG 2.5.3 Label in Name)', () => {
  it('flags a name that leaves out the visible text', () => {
    expect(mismatches('<button aria-label="Go">Delete</button>')).toHaveLength(1);
    expect(mismatches('<button aria-label="Open Ride 1">Ride 1 Cycle</button>')).toHaveLength(1);
  });

  it('accepts a name that starts with or contains the visible text', () => {
    expect(mismatches('<button aria-label="Delete — Ride 1">Delete</button>')).toEqual([]);
    expect(
      mismatches('<button aria-label="Rehearsal view — Ride 1">Rehearsal view</button>'),
    ).toEqual([]);
    expect(mismatches('<button aria-label="Open Ride 1">Ride 1</button>')).toEqual([]);
    expect(mismatches('<button aria-label="Start from the Cycle template">Cycle</button>')).toEqual(
      [],
    );
  });

  it('ignores case, punctuation and decorative content hidden from assistive technology', () => {
    expect(mismatches('<button aria-label="Delete — Ride 1"><svg></svg>DELETE</button>')).toEqual(
      [],
    );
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
    expect(mismatches('<button>Create</button><a href="/x">Go to Recents</a>')).toEqual([]);
  });

  it('reads aria-labelledby names', () => {
    expect(
      mismatches('<span id="n">Warm-up ride</span><button aria-labelledby="n">Delete</button>'),
    ).toHaveLength(1);
    expect(
      mismatches('<span id="n">Delete ride</span><button aria-labelledby="n">Delete</button>'),
    ).toEqual([]);
  });
});
