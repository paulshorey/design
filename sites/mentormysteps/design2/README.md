# Mentor My Steps — Concept 2 (Crest Editorial)

Pure HTML and CSS redesign mockup for **Mentor My Steps** (`https://www.mentormysteps.org/`), a Houston-based male development and mentorship nonprofit.

For client launch readiness, content requirements, and deployment blockers across both concepts, see the combined handoff guide at [../handoff.md](../handoff.md) (rendered on `/mentormysteps`).

## Structure

- **Redesigned HTML/CSS Mockup (root):**
  - `index.html` — Flagship Home page (Hero with dual-path quick-connect card, 4 Crest Pillars, About & Mission editorial section, 6 Coaching Disciplines gallery, Featured Voices strip, Get Involved & Donate panels, Houston Contact section)
  - `get-involved.html` — Five illustrated pathways to serve, partner, volunteer, give, or refer a young man
  - `donate.html` — Donor Impact Statement, What Your Gift Fuels breakdown, Three Ways to Give, and pure-HTML FAQ accordion
  - `give.html` — Pure-CSS interactive donation frequency/amount mockup, impact guide sidebar, Zelle & CashApp QR codes, and mail giving instructions
  - `testimonials.html` — Featured Donor Recognition spotlight (Rich Clark) and all 8 Mentor, Mentee, and Parent stories
  - `donation-thank-you.html` — Post-donation receipt confirmation mockup
  - `styles.css` — Single clean stylesheet with CSS custom properties derived from the official crest palette (`#0B1C3D` Navy & `#A37E3A` Burnished Gold)
- **Vector Brand Assets (`assets/images/`):**
  - `logo-color.svg` — Full-color vector recreation of the official heraldic shield crest and wordmark (`#0B1C3D` + `#A37E3A`)
  - `logo-mono.svg` — Single-ink `currentColor` monochrome vector logo
  - `crest-mono.svg` — Shield-only `currentColor` crest mark for watermarks and seals

## Notes

- Zero JavaScript — forms and donation controls are static HTML/CSS mockups ready to be wired once design and copy are approved.
- Open `index.html` directly in any browser or serve the directory with `python3 -m http.server`.
