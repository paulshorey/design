# Mentor My Steps

Open [index.html](index.html) directly in a browser. The eight design previews use plain HTML, one stylesheet, and local fonts and images. They need no build, server, scripts, or network access. See the [owner review brief](review/owner-brief.md) for the proposed copy, image needs, and questions for the organization.

| Preview | Purpose |
| --- | --- |
| [Home](index.html) and [About](index.html#about) | Explain the mission and give prospective mentors and families separate starting points. |
| [Programs](programs.html) | Illustrate how shared interests connect coaching with life skills. |
| [Get involved](get-involved.html) | Describe mentoring, referrals, volunteering, partnerships, and donations. |
| [Stories](testimonials.html) | Preserve the eight testimonials and distinguish the charity’s acknowledgment of a supporter. |
| [Contact](contact.html) | Display the office details and a disabled contact layout. |
| [Ways to give](donate.html) | Explain individual gifts, ongoing support, and partnerships. |
| [Giving](give.html) and [monthly layout](give.html#monthly) | Show disabled gift controls with two entry states. |
| [Thank-you preview](donation-thank-you-page.html) | Direct review link only. No transactions, receipts, or personal data. |

**Private archive.** [archive/](archive/README.md) holds the cleaned original and a description of the public pages captured on December 18, 2026. Keep it separate from anything distributed or deployed. The source payment QR images are still scannable. The Wix demo store, account tools, cart, and sample team were excluded from the redesign. The old YouTube destination needs confirmation before reuse.

## Working on the mockup

- Edit copy directly in the HTML files. The header, navigation, and footer repeat on each page. The stylesheet defines colors, typography, layout, and breakpoints. The mobile menu uses native HTML details and summary. Forms use disabled fieldsets without form elements or destinations.
- Header art uses [logo.svg](assets/logo.svg). [logo-mono.svg](assets/logo-mono.svg) inherits `currentColor` when inlined. Both trace the original [shield and lettering](archive/media/home-1.jpg) as paths. The transparent cutouts show the background. An external image does not inherit the page’s text color. The footer uses a white CSS filter on that image for offline viewing. For a custom tint, inline the monochrome SVG and set CSS `color` on its parent, or use it as a CSS mask over HTTP.
- The five [illustrative photos](review/photography.md) are generated placeholders. DM Sans and Newsreader are self-hosted Latin variable fonts from Fontsource. The [DM Sans license](assets/fonts/dm-sans-LICENSE.txt) and [Newsreader license](assets/fonts/newsreader-LICENSE.txt) accompany them.
- To share just the mockup from a reviewed commit, run `git archive --format=zip --prefix=mentor-my-steps/ --output=../mentor-my-steps.zip HEAD -- '*.html' styles.css assets ':!archive'` from the repository root. Include the owner brief with it. The static preview has no analytics or services attached.

## Review checks

Open every preview at phone, tablet, and wide desktop widths. Look for clipped headings, cropped faces, and horizontal scrolling. Follow both hero links and the mobile menu with the keyboard. Check the logo on dark and light surfaces. Follow both giving options, check that the highlighted frequency matches the link, and confirm that all form controls stay disabled. Test offline with the network panel open. There should be no external requests.

Before publication, confirm participant permissions, program details, contact information, donor recognition, impact claims, and giving instructions. Public launch, form processing, and payment integration are outside this mockup.
