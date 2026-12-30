import React, { useEffect, useState } from 'react';
import {
  Link,
  NavLink,
  Route,
  Routes,
  useParams,
} from 'react-router-dom';

function useSitesCatalog() {
  const [state, setState] = useState({
    loading: true,
    clients: [],
    sites: [],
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
      events = new EventSource('/__notslop_events');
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

function useDocumentTitle(title) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}

function formatIndex(index) {
  return String(index + 1).padStart(2, '0');
}

function formatStudyTitle(title, clientName) {
  if (!title || !clientName) return title;
  const escaped = clientName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = title.replace(new RegExp(`^${escaped}\\s*[—–-]\\s*`, 'i'), '').trim();
  return stripped || title;
}

function CollectionPage({ catalog }) {
  useDocumentTitle('notslop.design');

  if (catalog.loading) {
    return <section className="stage" aria-busy="true" />;
  }

  if (catalog.error) {
    return (
      <section className="stage">
        <p className="quiet-note">Unable to load collection.</p>
      </section>
    );
  }

  if (catalog.clients.length === 0) {
    return (
      <section className="stage">
        <p className="quiet-note">No works published yet.</p>
      </section>
    );
  }

  return (
    <section className="stage" aria-label="Collection">
      <h1 className="visually-hidden">notslop.design</h1>
      <ol className="collection-list">
        {catalog.clients.map((client, index) => {
          const count = client.designs.length;
          return (
            <li className="collection-item" key={client.slug}>
              <Link className="collection-row" to={client.urlPath}>
                <span className="index-num">{formatIndex(index)}</span>
                <span className="collection-name">{client.name}</span>
                <span className="collection-meta">
                  <span>
                    {count} {count === 1 ? 'concept' : 'concepts'}
                  </span>
                  <span className="collection-arrow" aria-hidden="true">
                    →
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function AboutPage() {
  useDocumentTitle('About — notslop.design');

  return (
    <section className="stage" aria-label="About">
      <h1 className="about-statement">A design showcase by Paul{'\u00A0'}Shorey.</h1>
      <p className="about-note">
        Visit{' '}
        <a
          className="inline-link"
          href="https://paulshorey.com"
          target="_blank"
          rel="noopener noreferrer"
        >
          paulshorey.com{' '}
          <span className="inline-arrow" aria-hidden="true">
            ↗
          </span>
        </a>{' '}
        for more information and to contact the designer.
      </p>
    </section>
  );
}

function ClientShowcasePage({ catalog }) {
  const { clientSlug } = useParams();
  const client = catalog.clients.find((c) => c.slug === clientSlug);

  useDocumentTitle(
    catalog.loading || catalog.error
      ? 'notslop.design'
      : client
        ? `${client.name} — notslop.design`
        : 'Not Found — notslop.design',
  );

  if (catalog.loading) {
    return <section className="stage stage--top" aria-busy="true" />;
  }

  if (catalog.error) {
    return (
      <section className="stage">
        <p className="quiet-note">Unable to load collection.</p>
      </section>
    );
  }

  if (!client) {
    return (
      <section className="stage">
        <p className="not-found-code">404</p>
        <h1 className="not-found-title">Not found.</h1>
        <Link className="back-link" to="/">
          <span className="back-arrow" aria-hidden="true">
            ←
          </span>{' '}
          Collection
        </Link>
      </section>
    );
  }

  return (
    <section className="stage stage--top">
      <Link className="back-link" to="/">
        <span className="back-arrow" aria-hidden="true">
          ←
        </span>{' '}
        Collection
      </Link>

      <h1 className="exhibition-title">{client.name}</h1>

      <div className="studies-grid">
        {client.designs.map((site, index) => {
          const studyTitle = formatStudyTitle(site.title, client.name);
          return (
            <article className="study" key={site.key}>
              <div className="study-body">
                <span className="index-num">{formatIndex(index)}</span>
                <h2 className="study-title">
                  <a className="study-title-link" href={site.urlPath}>
                    {studyTitle}
                  </a>
                </h2>
                {site.description && (
                  <p className="study-description">{site.description}</p>
                )}
              </div>

              <div className="study-actions">
                <a
                  className="study-action"
                  href={site.urlPath}
                  aria-label={`View ${studyTitle}`}
                >
                  View{' '}
                  <span className="study-arrow" aria-hidden="true">
                    ↗
                  </span>
                </a>

                {site.downloadUrl && (
                  <a
                    className="study-action study-action--download"
                    href={site.downloadUrl}
                    download={site.downloadFilename || undefined}
                    aria-label={`Download .zip for ${studyTitle}`}
                  >
                    Download .zip{' '}
                    <span className="study-download-arrow" aria-hidden="true">
                      ↓
                    </span>
                  </a>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default function App() {
  const catalog = useSitesCatalog();

  return (
    <div className="shell">
      <header className="site-header">
        <Link className="wordmark" to="/">
          notslop.design
        </Link>

        <nav className="site-nav" aria-label="Primary">
          <NavLink to="/" end>
            Collection
          </NavLink>
          <NavLink to="/about">About</NavLink>
        </nav>
      </header>

      <main>
        <Routes>
          <Route path="/" element={<CollectionPage catalog={catalog} />} />
          <Route path="/about" element={<AboutPage />} />
          <Route
            path="/:clientSlug"
            element={<ClientShowcasePage catalog={catalog} />}
          />
        </Routes>
      </main>

      <footer className="site-footer">
        <a
          href="https://paulshorey.com"
          target="_blank"
          rel="noopener noreferrer"
        >
          Paul Shorey
        </a>
      </footer>
    </div>
  );
}
