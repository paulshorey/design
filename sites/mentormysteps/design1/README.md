# Mentor My Steps — Concept 1 (Clean Editorial)

Open [index.html](index.html) directly in a browser. The eight design previews use plain HTML, one stylesheet, and self-hosted fonts and local vector/image assets. They need no build, server, scripts, or external network access.

For client launch readiness, content requirements, and deployment blockers across both concepts, see the combined handoff guide at [../handoff.md](../handoff.md) (rendered on `/mentormysteps`).

| Preview | Purpose |
| --- | --- |
| [Home](index.html) and [About](index.html#about) | Explain the mission and give prospective mentors and families separate starting points. |
| [Programs](programs.html) | Illustrate how shared interests connect coaching with life skills. |
| [Get involved](get-involved.html) | Describe mentoring, referrals, volunteering, partnerships, and donations. |
| [Stories](testimonials.html) | Preserve the eight testimonials and spotlight the donor acknowledgment. |
| [Contact](contact.html) | Display the office details and a disabled contact layout. |
| [Ways to give](donate.html) | Explain individual gifts, ongoing support, and partnerships. |
| [Giving](give.html) and [monthly layout](give.html#monthly) | Show disabled gift controls with two entry states. |
| [Thank-you preview](donation-thank-you-page.html) | Direct review link only. No transactions, receipts, or personal data. |

## Working on the mockup

- Edit copy directly in the HTML files. The utility contact bar, navigation header, and institutional footer repeat on each page. The stylesheet defines colors, typography, gradients, layout, and breakpoints. The mobile menu uses native HTML `<details>` and `<summary>`. Forms use disabled `<fieldset>` blocks without submission endpoints.
- Brand art uses [logo.svg](assets/logo.svg), [logo-mono.svg](assets/logo-mono.svg), and [crest-mono.svg](assets/crest-mono.svg).
- The five [illustrative photos](review/photography.md) are generated placeholders. DM Sans and Newsreader are self-hosted Latin variable fonts from Fontsource ([DM Sans license](assets/fonts/dm-sans-LICENSE.txt), [Newsreader license](assets/fonts/newsreader-LICENSE.txt)).
- See [review/design-notes.md](review/design-notes.md) for benchmark design references.

## Review checks

Open every preview at phone, tablet, and wide desktop widths. Check for clipped headings, cropped faces, and horizontal scrolling. Follow both hero links and the mobile menu with the keyboard. Check the crest and logo on dark and light surfaces. Test offline with the network panel open—there should be no external requests.
