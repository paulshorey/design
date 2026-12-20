# Mentor My Steps — Website Redesign Mockup

Pure HTML and CSS redesign mockup for **Mentor My Steps** (`https://www.mentormysteps.org/`), a Houston-based male development and mentorship nonprofit.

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
  - `logo-mono.svg` — Single-ink `currentColor` monochrome vector logo (no hardcoded colors; inherits CSS `color` when inlined or tints cleanly for dark headers, footers, and watermarks)
  - `crest-mono.svg` — Shield-only `currentColor` crest mark for watermarks and seals
- **Archived Baseline (`archive/original-baseline/`):**
  - Full untouched copy of the initial stripped-down pure HTML/CSS baseline downloaded from `mentormysteps.org`, preserved in case you ever want to restart from the original layout.

## Notes

- Zero JavaScript — forms and donation controls are static HTML/CSS mockups ready to be wired to production form/payment backends once design and copy are finalized with the organizer.
- Open `index.html` directly in any browser or serve the directory with `python3 -m http.server`.
