import React, { useEffect, useState } from 'react';
import {
  Link,
  NavLink,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router-dom';

function useSitesCatalog() {
  const [state, setState] = useState({
    loading: true,
    clients: [],
    sites: [],
    mode: '',
    error: null,
  });

  useEffect(() => {
    let active = true;
    let requestSeq = 0;

    function loadCatalog() {
      const seq = ++requestSeq;
      fetch('/api/sites', { cache: 'no-store' })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((data) => {
          if (!active || seq !== requestSeq) return;
          setState({
            loading: false,
            clients: data.clients || [],
            sites: data.sites || [],
            mode: data.mode || '',
            error: null,
          });
        })
        .catch((err) => {
          if (!active || seq !== requestSeq) return;
          setState((prev) => ({ ...prev, loading: false, error: err.message }));
        });
    }

    loadCatalog();

    let events;
    let seenConnected = false;
    if (import.meta.env.DEV && typeof EventSource !== 'undefined') {
      events = new EventSource('/__noslop_events');
      events.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'connected') {
            if (seenConnected) {
              loadCatalog();
            }
            seenConnected = true;
          } else if (msg.type === 'sites-changed' || msg.type === 'site-ready') {
            loadCatalog();
          }
        } catch {
          // ignore malformed event payloads
        }
      };
    }

    return () => {
      active = false;
      events?.close();
    };
  }, []);

  return state;
}

function HomePage({ catalog }) {
  const featuredClient =
    catalog.clients.find((c) => c.slug === 'mentormysteps') || catalog.clients[0];

  return (
    <>
      <p className="eyebrow">noslop.design — Independent Design & Prototyping Studio</p>
      <h1 className="hero-title">No slop. Just craft.</h1>
      <p className="hero-lead">
        We build sharp interactive mockups, working web prototypes, and opinionated
        digital products. Every client gets a dedicated review portal here, with each
        concept hosted as its own isolated web app at a level-2 subpath.
      </p>

      <div className="cta-row">
        {featuredClient && (
          <Link className="btn btn-primary" to={featuredClient.urlPath}>
            Open {featuredClient.name} Portal →
          </Link>
        )}
        <Link className="btn btn-secondary" to="/about">
          How the Studio Works
        </Link>
      </div>

      <section className="section">
        <div className="section-header">
          <h2 className="section-title">Client Preview Portals</h2>
          <span className="route-pill">Auto-discovered from sites/&lt;client&gt;/&lt;design&gt;</span>
        </div>

        {catalog.loading ? (
          <p>Loading client portals…</p>
        ) : (
          <div className="grid-2">
            {catalog.clients.map((client) => (
              <article className="card card-accent" key={client.slug}>
                <div>
                  <div className="meta-row" style={{ marginBottom: 12 }}>
                    <span className="tag">Level-1 Portal</span>
                    <span className="path-code">{client.urlPath}</span>
                  </div>
                  <h3>{client.name}</h3>
                  <p>
                    {client.designs.length} standalone minisite
                    {client.designs.length === 1 ? '' : 's'} ready for review:{' '}
                    {client.designs.map((d) => d.design).join(', ')}.
                  </p>
                </div>
                <Link className="card-link" to={client.urlPath}>
                  View {client.name} demos →
                </Link>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-header">
          <h2 className="section-title">Live Path-Based Routing Map</h2>
          <span className="route-pill">Single domain · Multi-app isolation</span>
        </div>

        <table className="routing-table">
          <thead>
            <tr>
              <th>Path</th>
              <th>Depth</th>
              <th>Handled By</th>
              <th>Try It</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><span className="path-code">/</span></td>
              <td>Level 0</td>
              <td>Main marketing web app (React SPA)</td>
              <td><Link className="card-link" to="/">Here</Link></td>
            </tr>
            <tr>
              <td><span className="path-code">/about</span></td>
              <td>Level 1</td>
              <td>Main marketing web app (client-side route)</td>
              <td><Link className="card-link" to="/about">Open /about</Link></td>
            </tr>
            {catalog.clients.map((client) => (
              <tr key={`portal-${client.slug}`}>
                <td><span className="path-code">{client.urlPath}</span></td>
                <td>Level 1</td>
                <td>Main marketing web app ({client.name} hub page)</td>
                <td><Link className="card-link" to={client.urlPath}>Open {client.urlPath}</Link></td>
              </tr>
            ))}
            {catalog.sites.map((site) => (
              <tr key={site.key}>
                <td><span className="path-code">{site.urlPath}</span></td>
                <td>Level 2</td>
                <td>
                  Standalone <strong>{site.type}</strong> minisite in{' '}
                  <code>sites/{site.key}/</code>
                </td>
                <td>
                  <a className="card-link" href={site.urlPath}>
                    Launch standalone site ↗
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

function AboutPage() {
  return (
    <>
      <p className="eyebrow">Level-1 Route · /about</p>
      <h1 className="hero-title">Built for real demos, not static decks.</h1>
      <p className="hero-lead">
        Slide decks hide how an interface actually feels. At noslop.design, every
        direction is shipped as a live URL on our domain so stakeholders click,
        resize, and test real code on day one.
      </p>

      <section className="section">
        <div className="grid-3">
          <article className="card">
            <div>
              <p className="eyebrow">01 / Marketing Shell</p>
              <h3>Level 0 &amp; Level 1</h3>
              <p>
                The agency SPA owns <code>/</code>, <code>/about</code>, and every{' '}
                <code>/&lt;client&gt;</code> hub page using standard client-side routing.
              </p>
            </div>
          </article>

          <article className="card">
            <div>
              <p className="eyebrow">02 / Standalone Minisites</p>
              <h3>Level 2 Subpaths</h3>
              <p>
                Each <code>sites/&lt;client&gt;/&lt;design&gt;/</code> directory is an
                independent site — a full Vite web app, plain HTML/CSS/JS, or a
                proxied Node.js app.
              </p>
            </div>
          </article>

          <article className="card">
            <div>
              <p className="eyebrow">03 / Zero-Config Discovery</p>
              <h3>Drop In &amp; Ship</h3>
              <p>
                Add a folder under <code>sites/acme/concept1/</code> and the gateway
                routes <code>/acme/concept1/</code> immediately — locally or inside
                Docker.
              </p>
            </div>
          </article>
        </div>
      </section>
    </>
  );
}

function ClientPortalPage({ catalog }) {
  const { clientSlug } = useParams();
  const client = catalog.clients.find((c) => c.slug === clientSlug);

  if (catalog.loading) {
    return <p>Loading client workspace…</p>;
  }

  if (!client) {
    return (
      <>
        <p className="eyebrow">Level-1 Route · /{clientSlug}</p>
        <h1 className="hero-title">Client portal not found.</h1>
        <p className="hero-lead">
          There are no minisites registered under <code>sites/{clientSlug}/</code> yet.
          Create <code>sites/{clientSlug}/design1/index.html</code> to activate this
          client portal automatically.
        </p>
        <Link className="btn btn-primary" to="/">
          ← Back to noslop.design
        </Link>
      </>
    );
  }

  return (
    <>
      <p className="eyebrow">Client Review Portal · /{client.slug}</p>
      <h1 className="hero-title">{client.name}</h1>
      <p className="hero-lead">
        This page is served by the main <code>noslop.design</code> web app at level-1
        path <code>{client.urlPath}</code>. Each card below launches a completely
        separate, standalone web application hosted at its own level-2 path.
      </p>

      <section className="section">
        <div className="section-header">
          <h2 className="section-title">
            Standalone Concepts ({client.designs.length})
          </h2>
          <span className="route-pill">Full document handoff on click</span>
        </div>

        <div className="grid-2">
          {client.designs.map((site) => (
            <article className="card card-accent" key={site.key}>
              <div>
                <div className="meta-row" style={{ marginBottom: 14 }}>
                  <span className="tag tag-live">{site.status}</span>
                  <span className="tag">{site.type}</span>
                  {site.tags.map((tag) => (
                    <span className="tag" key={tag}>
                      {tag}
                    </span>
                  ))}
                </div>
                <h3>{site.title}</h3>
                <p style={{ marginBottom: 14 }}>{site.description}</p>
                <span className="path-code">noslop.design{site.urlPath}</span>
              </div>

              <a className="btn btn-primary" href={site.urlPath}>
                Open {site.design} Minisite ↗
              </a>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}

export default function App() {
  const location = useLocation();
  const catalog = useSitesCatalog();

  return (
    <div className="shell">
      <header className="topbar">
        <Link className="brand" to="/">
          <span className="brand-mark" aria-hidden="true" />
          noslop.design
        </Link>

        <nav className="nav" aria-label="Main navigation">
          <NavLink to="/" end>
            Home
          </NavLink>
          <NavLink to="/about">About</NavLink>
          {catalog.clients.map((client) => (
            <NavLink key={client.slug} to={client.urlPath}>
              {client.name}
            </NavLink>
          ))}
        </nav>

        <span className="route-pill">SPA route: {location.pathname}</span>
      </header>

      <main className="main">
        <Routes>
          <Route path="/" element={<HomePage catalog={catalog} />} />
          <Route path="/about" element={<AboutPage />} />
          <Route
            path="/:clientSlug"
            element={<ClientPortalPage catalog={catalog} />}
          />
        </Routes>
      </main>

      <footer className="footer">
        <span>noslop.design — Marketing App (Level 0 &amp; Level 1)</span>
        <span>Gateway mode: {catalog.mode || 'local'}</span>
      </footer>
    </div>
  );
}
