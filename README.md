# Lunar Gateway Application Ecosystem

Created by [Greg Oyan](https://greg-oyan.github.io/) · [Citation](CITATION.cff)

An interactive exploration of NASA's Lunar Gateway program — a 3D orbital simulation paired with five web apps that walk through the program's acquisition artifacts (work breakdown structure, cost estimate, schedule, risk register, and contract documents). A program overview dashboard and a cost and schedule confidence simulator sit on top of them.

Built to demonstrate what one analyst working with AI coding tools can produce from a single public NASA technical document.

**Live site:** https://greg-oyan.github.io/lunar-gateway/

![Lunar Gateway 3D Simulation](Gateway_Thumbnail.png)

---

## What this is

I'm not a software engineer. Over a few months I took a 142-page public NASA technical document and used AI coding tools to build out a full acquisition package and turn it into a navigable web ecosystem — the kind of connected view that normally takes a team of people many months to produce.

This repository is the result. It's evidence for a simple claim: the wall between thinking and building is collapsing, and domain expertise plus AI tooling can now carry an idea from concept to working software without an engineering team.

## What's in here

| App | What it does |
|---|---|
| **3D Simulation** (`/`) | A Three.js orbital visualization of Gateway around the Moon, with a guided tour mode and a free-explore demo mode |
| **Program Overview** (`/overview/`) | Cost, schedule, and risk on one screen: headline figures, cost by element, a risk matrix, and annual spend above the phases and milestones on one time axis. An element scorecard folds open underneath. Any element drills down and carries its scope into the other apps |
| **WBS Explorer** (`/wbs/`) | Browse the Work Breakdown Structure — the hierarchical backbone that every other artifact hangs off |
| **Cost Explorer** (`/cost/`) | 100+ cost estimate line items tied back to WBS elements, with phasing and basis of estimate |
| **Schedule Explorer** (`/schedule/`) | 165 tasks and milestones from the master schedule |
| **Risk Register** (`/risk/`) | 22 program risks with likelihood/impact and cross-references to schedule milestones |
| **Documents Explorer** (`/documents/`) | 42 contract documents organized by type and phase |
| **Confidence Lab** (`/confidence/`) | A 10,000-trial Monte Carlo simulation of program cost and the first launch date, built from the estimate's low/base/high ranges and the risk register. Cost confidence curve, joint cost-and-date confidence, growth by source, and a fold-open table with a switch for every risk |

**Search everything:** press `Ctrl K` (`Cmd K` on a Mac) or `/` in any app, including the simulation, to search every WBS element, milestone, risk, document, and glossary term and jump straight to it.

The explorer apps share a cross-navigation layer — click a WBS ID inside the Cost Explorer and you'll land on the matching node in the WBS Explorer, with the context preserved. That's the point: individual artifacts are just puzzle pieces, but when they're wired together they become a navigable system.

## How every app is laid out

The five explorers follow one pattern, so learning one teaches the rest:

- **One title line**, then one workspace: a list or map on the left, the selected item on the right.
- **Controls sit on the thing they change.** Search and filters are inside the list they filter. The Risk Explorer's 5 by 5 matrix is itself the filter: click a cell.
- **List rows identify, the detail pane explains.** Nothing is stated twice on a screen.
- **One "Open in" row** under every selected item hands that item to the other apps with its context attached. Where you came from shows as a single pill with a Clear button.
- **Reference detail folds away** (technical framing, score math, evidence, sources) and opens in place.

## The simulation layer

`suite-assets/simulation-layer.js` and `simulation-layer.css` sit on top of `index.html` and use the simulation's existing controls:

- The launch screen has one primary action, Start Demo.
- The HUD leads with live telemetry. Fixed station facts open from "Station facts".
- Mouse and keyboard hints open from "Controls" instead of sitting on screen.
- A first-run prompt offers "Fly to Gateway", then points at the modules. It slows time to 1x first, because at the opening 600x the station outruns the camera. It goes away once a module is selected or it is dismissed.
- The module panel gains an Overview link and says "Open in" once.

Add `?layer=off` to the URL to see the simulation exactly as `index.html` draws it, or set `SIMULATION_LAYER_ENABLED` to `false` in `suite-assets/suite-context.js` to remove the layer. `scripts/verify-suite.mjs` fails if `index.html` drops an element the layer depends on.

### Orbit and assembly playback

The **Orbit View** uses one periodic solution of the Earth–Moon circular restricted three-body problem (CR3BP), not an ellipse or a downloaded spacecraft track. `node scripts/build-nrho.mjs` regenerates `suite-assets/data/gateway-nrho.json` without dependencies; use `--check` to verify it. The build starts at a southern apolune seed, fixes the period to 2/9 of the mean lunar synodic month, and differentially corrects the initial `x`, `z`, and `vy` by Newton iteration with a central-difference Jacobian. A fourth-order Runge–Kutta integrator finds the opposite symmetry-plane crossing with `y = vx = vz = 0`. Reflection yields the full loop; a separate finer-step full propagation checks closure. The table records the mass ratio, distance and time scales, seed, corrected state, numerical residuals and 2,048 equally spaced position/velocity samples. Periodic cubic Hermite interpolation gives the position and its analytic derivative at any time.

The calculated orbit is **6.562353 days**, with **1,487.81 km** perilune (86.82° N) and **69,433.11 km** apolune (79.41° S). Distances, altitudes and speeds use the same Moon-centered rotating frame. The Earth–Moon distance and body radii use one common scale; the station is exaggerated for visibility. The Sun direction advances at the mean synodic rate from an illustrative phase, not a dated solar ephemeris. The model does not predict eclipses, libration, stationkeeping or an actual flight. NASA’s published figures are authoritative: [Baseline Orbit Generation (2023), Figure 1 and its note](https://ntrs.nasa.gov/citations/20230010734) and [Attitude Control and Orbit Determination (2019), Introduction](https://ntrs.nasa.gov/citations/20190000673).

Open **Build timeline & lenses** and scrub the illustrative plan from 2027, or play it at 60 plan days per second. This calendar is independent of the orbit clock. PPE and HALO (the model’s MHC) first appear at the NRHO insertion milestone, I-HAB at berthing/activation, and Canadarm3 (EVR) and the airlock at their first scheduled on-orbit/docking work; dates come from the Schedule Explorer’s milestone/task data. US-HAB has no scheduled arrival in that data and is shown only in the assembled reference. Costs are linked WBS base estimates, and risk colors are tied to the primary linked register score—not actual contract values or current risk ratings. [GAO (July 2026)](https://files.gao.gov/reports/GAO-26-108556/index.html) reports that NASA paused Gateway in March 2026 and that December 2027 was the pre-pause launch-readiness baseline; the suite’s illustrative plan uses April 2027 for launch.

**South pole view** starts at modeled apolune with a zoomed view from the station location. **Person for scale** places a 1.75 m reference beside the approximate habitat mesh. The scene starts paused and camera moves cut rather than tween when reduced motion is enabled. Phones and software WebGL use a lighter pixel budget and skip post-processing and shadow maps; without WebGL 2 the page offers a 2D projection of the same orbit and links to the rest of the suite.

## How it was built

- **AI tooling:** Claude Code (Opus 4.6) and Codex (GPT 5.3)
- **Hardware:** a personal laptop
- **Stack:** vanilla JavaScript, no framework. Three.js for the simulation. Hosted on GitHub Pages.
- **Data:** derived from publicly available NASA technical documentation and reformatted into the kind of artifacts a government acquisition team would produce

## Data disclaimer

The figures, schedules, and risks in this repository are **illustrative, not authoritative**. They were generated from public NASA source material to demonstrate what an acquisition package for a program like Gateway looks like in practice. Nothing here represents actual contract values, official government positions, or any specific organization's work.

NASA paused and restructured the Gateway program in early 2026. The data reflects the program as it was publicly described before that change.

## The Confidence Lab model

The Confidence Lab is an illustrative model on illustrative data. It is not a NASA estimate or a formal joint confidence level. What it reads from the repo data and what it assumes are kept separate:

- **Read from the data:** element cost ranges (low, base, high), risk likelihood and impact scores, WBS links, the first launch milestone, and annual spend.
- **Assumed:** how a 1 to 5 likelihood score maps to a probability, how a 1 to 5 impact score maps to dollars and months of slip, how concurrent slips overlap, what a month of delay costs, and how correlated the elements are.

Every assumption is a named constant at the top of `confidence/model.js`, is listed on screen under "Model assumptions", and the three that matter most have sliders. The seed is fixed, so a scenario always returns the same numbers, and the scenario is stored in the URL so it can be shared.

## Checks

```bash
node scripts/verify-suite.mjs
node scripts/check-static-data.mjs
node scripts/build-nrho.mjs --check
npm run test:e2e
```

`verify-suite.mjs` covers register parity, score invariants, crosswalk integrity, nav parity across every app, reconciliation of the Overview's cost figures against the source CSVs, sanity checks on the Confidence Lab model (reproducible, growth sources sum to the total, matches the closed-form mean with risks off), protected-file integrity against `scripts/protected-files.sha256.json`, and that every element the simulation layer hooks into still exists in `index.html`. `npm run test:e2e` runs Playwright smoke, handoff, Ctrl-K search, Confidence Lab snapshot, offline vendored-asset, and axe accessibility checks across all 8 pages.

## Running locally

The apps are static HTML/JS — you can serve the repo root with the included Node server or any static server.

```bash
# Included Node server (http://127.0.0.1:4073/)
node server.mjs

# Python
python3 -m http.server 8080

# Or Node
npx serve .
```

Then open http://localhost:8080 for the simulation, or http://localhost:8080/overview/ (or `/wbs/`, `/cost/`, `/schedule/`, `/risk/`, `/documents/`, `/confidence/`) for any of the apps.

## Known limitations

- **Mobile:** every app reflows to a single column at phone widths. The Schedule Explorer's timeline scrolls sideways there, and the 3D simulation is best on a larger screen.
- **Browser support:** tested in recent Chrome and Safari. The 3D simulation is WebGL-heavy — older hardware may struggle.

## License

MIT. See [LICENSE](LICENSE).

## Contact

Greg Oyan — [gregory.oyan@gmail.com](mailto:gregory.oyan@gmail.com) · [LinkedIn](https://www.linkedin.com/in/gregoryoyan) · [Substack](https://substack.com/@gregoyan)
