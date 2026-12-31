import React, { useEffect, useState } from "react";
import { Link, NavLink, Route, Routes, useParams } from "react-router-dom";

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
      fetch("/api/sites", { cache: "no-store" })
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
    if (import.meta.env.DEV && typeof EventSource !== "undefined") {
      events = new EventSource("/__notslop_events");
      events.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "connected") {
            if (seenConnected) {
              loadCatalog();
            }
            seenConnected = true;
          } else if (
            msg.type === "sites-changed" ||
            msg.type === "site-ready"
          ) {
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
  return String(index + 1).padStart(2, "0");
}

function formatStudyTitle(title, clientName) {
  if (!title || !clientName) return title;
  const escaped = clientName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = title
    .replace(new RegExp(`^${escaped}\\s*[—–-]\\s*`, "i"), "")
    .trim();
  return stripped || title;
}

function CollectionPage({ catalog }) {
  useDocumentTitle("notslop.design");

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
                    {count} {count === 1 ? "concept" : "concepts"}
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
  useDocumentTitle("About — notslop.design");

  return (
    <section className="stage" aria-label="About">
      <h1 className="about-statement">
        A design showcase by Paul{"\u00A0"}Shorey.
      </h1>
      <p className="about-note">
        Visit{" "}
        <a
          className="inline-link"
          href="https://paulshorey.com"
          target="_blank"
          rel="noopener noreferrer"
        >
          paulshorey.com{" "}
          <span className="inline-arrow" aria-hidden="true">
            ↗
          </span>
        </a>{" "}
        for more information and to contact the designer.
      </p>
    </section>
  );
}

function renderInlineMarkdown(text) {
  const tokenRegex = /(\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\))/g;
  const nodes = [];
  let lastIndex = 0;
  let match;
  let keyIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    if (match[2] !== undefined) {
      nodes.push(
        <strong key={`b-${keyIdx++}`}>{renderInlineMarkdown(match[2])}</strong>,
      );
    } else if (match[3] !== undefined) {
      nodes.push(
        <code className="handoff-code" key={`c-${keyIdx++}`}>
          {match[3]}
        </code>,
      );
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const href = match[5].trim();
      const safeHref = /^(https?:\/\/|mailto:|tel:)/i.test(href) ? href : null;
      if (safeHref) {
        const isExternal = /^https?:\/\//i.test(safeHref);
        nodes.push(
          <a
            key={`l-${keyIdx++}`}
            className="inline-link"
            href={safeHref}
            target={isExternal ? "_blank" : undefined}
            rel={isExternal ? "noopener noreferrer" : undefined}
          >
            {match[4]}
          </a>,
        );
      } else {
        nodes.push(match[4]);
      }
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function ClientHandoffSection({ handoff }) {
  if (!handoff) return null;

  return (
    <section
      id="launch-recommendations"
      className="handoff"
      aria-labelledby="handoff-heading"
    >
      <header className="handoff-header">
        <p className="handoff-kicker">Before Launch</p>
        <h2 id="handoff-heading" className="handoff-title">
          {handoff.title}
        </h2>
        {handoff.intro?.length > 0 && (
          <div className="handoff-intro">
            {handoff.intro.map((paragraph, idx) => (
              <p key={idx}>{renderInlineMarkdown(paragraph)}</p>
            ))}
          </div>
        )}
      </header>

      <ol className="handoff-sections">
        {handoff.sections.map((section, sectionIdx) => (
          <li className="handoff-section" key={section.heading}>
            <div className="handoff-section-head">
              <span className="index-num">{formatIndex(sectionIdx)}</span>
              <h3 className="handoff-section-title">{section.heading}</h3>
            </div>
            <div className="handoff-section-body">
              {section.blocks.map((block, blockIdx) => {
                if (block.type === "paragraph") {
                  return (
                    <p className="handoff-paragraph" key={blockIdx}>
                      {renderInlineMarkdown(block.text)}
                    </p>
                  );
                }
                if (block.type === "subheading") {
                  return (
                    <h4 className="handoff-subheading" key={blockIdx}>
                      {block.text}
                    </h4>
                  );
                }
                if (block.type === "list") {
                  const ListTag = block.ordered ? "ol" : "ul";
                  return (
                    <ListTag className="handoff-list" key={blockIdx}>
                      {block.items.map((item, itemIdx) => (
                        <li key={itemIdx}>
                          <span>{renderInlineMarkdown(item.text)}</span>
                          {item.subitems?.length > 0 && (
                            <ul className="handoff-sublist">
                              {item.subitems.map((sub, subIdx) => (
                                <li key={subIdx}>
                                  {renderInlineMarkdown(sub)}
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      ))}
                    </ListTag>
                  );
                }
                return null;
              })}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function ClientShowcasePage({ catalog }) {
  const { clientSlug } = useParams();
  const client = catalog.clients.find((c) => c.slug === clientSlug);

  useDocumentTitle(
    catalog.loading || catalog.error
      ? "notslop.design"
      : client
        ? `${client.name} — notslop.design`
        : "Not Found — notslop.design",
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
          </span>{" "}
          Collection
        </Link>
      </section>
    );
  }

  return (
    <section className="stage stage--top">
      <div className="exhibition-header">
        <h1 className="exhibition-title">{client.name}</h1>

        {client.handoff && (
          <a className="handoff-jump" href="#launch-recommendations">
            Launch readiness &amp; client handoff notes{" "}
            <span className="handoff-jump-arrow" aria-hidden="true">
              ↓
            </span>
          </a>
        )}
      </div>

      <div className="studies-grid">
        {client.designs.map((site) => {
          const studyTitle = formatStudyTitle(site.title, client.name);
          return (
            <article className="study" key={site.key}>
              <div className="study-body">
                <h2 className="study-title">
                  <a
                    className="study-title-link"
                    href={site.urlPath}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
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
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`View ${studyTitle}`}
                >
                  View{" "}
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
                    Download .zip{" "}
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

      <ClientHandoffSection handoff={client.handoff} />
    </section>
  );
}

export default function App() {
  const catalog = useSitesCatalog();

  return (
    <div className="shell">
      <header className="site-header">
        <NavLink className="wordmark" to="/" end>
          notslop.design
        </NavLink>

        <nav className="site-nav" aria-label="Primary">
          <NavLink to="/" end>
            Concepts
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
