# Browser smokes

The [responsive Playwright smoke](../../../e2e/narrow-width.spec.ts) runs in the
standard e2e suite. It uses the e2e Worker, a fresh local D1 database and mock
providers. The browser blocks service workers and external HTTP requests for
this spec.

With the workspace dependencies and Playwright Chromium already available,
run from the repository root:

```sh
pnpm --filter @ritmofit/web build
pnpm --filter @ritmofit/e2e e2e narrow-width.spec.ts --workers=2
```

The matrix runs at **320×568, 390×844, 640×400, 680×800, 953×800, and 1280×800**
CSS pixels. The 640×400 case represents the layout space of a 1280×800 viewport
at 200% zoom. The two phone widths use mobile emulation. Set `E2E_PORT` if the
default local port (8798) is occupied. Run only one e2e command per checkout so
each run owns its local fixture database and artifacts.

## Legacy narrow-width coverage

The standalone entry point is retired. Each row below maps its checks to the
replacement spec, which runs every row at all six widths.

| Legacy check                                                  | Maintained coverage                                                                                                                                                                                                                     |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Marketing, login and the empty dashboard                      | Follow Sign in and sign up, dismiss onboarding, confirm empty Classes and measure overflow on each surface.                                                                                                                             |
| Create and open a class, add two manual tracks                | Create an empty Cycle class, assert direct navigation to Builder, add two three-minute tracks and later reopen the same class from Classes.                                                                                             |
| Default cover, populated Builder and reachable primary action | Measure the 120px cover and its placement relative to the title, check document overflow, and hit-test Run live with the inspector open. If Run live is below the fold, Playwright also checks that it can scroll to and click it.      |
| Provisional pulse, missing BPM and auto-banding               | Assert the auto-shaped Class Pulse state, two row BPM labels and the missing-BPM summary, then open the timeline and assert the provisional band and its auto mark.                                                                     |
| Inspector sizing and overflow                                 | Count one picker across all visible track inspectors and check its full-row layout with nonzero group and summary widths. The current two-column picker keeps all five zone labels visible and within their buttons at each width.      |
| Advanced disclosure                                           | Confirm Downbeat starts hidden, appears on expansion and the expanded inspector fits the viewport.                                                                                                                                      |
| Music and Account                                             | Follow the Music button to Your library, confirm the services group, then open the fixture instructor's Account. Both pages are checked for overflow.                                                                                   |
| Music connections dialog                                      | Check the document and dialog scroll container for horizontal overflow. Verify the dialog receives focus, makes the background inert and aria-hidden, wraps focus in both directions and restores the trigger and background on Escape. |
| Live at rest                                                  | Reopen the class, enter Live without music, check the ready prompt and absence of the empty cue prompt, check the document and Live scroll container for horizontal overflow, and confirm End Class returns to Builder.                 |

Playwright retains screenshots and traces on failure. The spec saves an
additional Advanced inspector screenshot per viewport under `e2e/.state/shots/`.
