import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';

function Oscilloscope() {
  const canvasRef = useRef(null);
  const [freq, setFreq] = useState(3.2);
  const [harmonics, setHarmonics] = useState(0.45);
  const [drive, setDrive] = useState(1.2);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let frameId;
    let phase = 0;

    function draw() {
      const { width, height } = canvas;
      ctx.fillStyle = '#07080a';
      ctx.fillRect(0, 0, width, height);

      // Subtle oscilloscope graticule
      ctx.strokeStyle = '#181c24';
      ctx.lineWidth = 1;
      for (let x = 0; x <= width; x += width / 8) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      for (let y = 0; y <= height; y += height / 4) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // Live signal curve
      ctx.strokeStyle = '#f5a623';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      const mid = height / 2;
      for (let x = 0; x < width; x++) {
        const t = (x / width) * Math.PI * 2 * freq + phase;
        const raw =
          Math.sin(t) +
          harmonics * Math.sin(t * 3 + 0.6) +
          (harmonics * 0.4) * Math.cos(t * 5);
        const shaped = Math.tanh(raw * drive);
        const y = mid - shaped * (height * 0.36);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      phase += 0.035;
      frameId = requestAnimationFrame(draw);
    }

    frameId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frameId);
  }, [freq, harmonics, drive]);

  return (
    <div className="scope-panel">
      <canvas ref={canvasRef} className="scope-canvas" width={560} height={240} />
      <div className="controls">
        <div className="control">
          <label>
            <span>OSCILLATOR FREQ</span>
            <strong>{(freq * 110).toFixed(0)} Hz</strong>
          </label>
          <input
            type="range"
            min="1"
            max="8"
            step="0.1"
            value={freq}
            onChange={(e) => setFreq(Number(e.target.value))}
          />
        </div>
        <div className="control">
          <label>
            <span>HARMONIC FOLD</span>
            <strong>{Math.round(harmonics * 100)}%</strong>
          </label>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={harmonics}
            onChange={(e) => setHarmonics(Number(e.target.value))}
          />
        </div>
        <div className="control">
          <label>
            <span>ANALOG DRIVE</span>
            <strong>{drive.toFixed(2)}x</strong>
          </label>
          <input
            type="range"
            min="0.5"
            max="3"
            step="0.05"
            value={drive}
            onChange={(e) => setDrive(Number(e.target.value))}
          />
        </div>
      </div>
    </div>
  );
}

function OverviewPage() {
  return (
    <>
      <p className="kicker">Northstar Labs · Hardware Concept 01</p>
      <h1 className="title">KRONOS-01 Field Synth</h1>
      <p className="subtitle">
        A pocketable 4-voice hybrid wavefolder machined from bead-blasted aluminum.
        This standalone Vite web app runs in total isolation at{' '}
        <code>/client1/design1/</code> with its own router and assets.
      </p>

      <Oscilloscope />

      <div className="spec-grid">
        <div className="spec-card">
          <div className="spec-label">Polyphony</div>
          <div className="spec-value">4-Voice Hybrid</div>
        </div>
        <div className="spec-card">
          <div className="spec-label">Chassis</div>
          <div className="spec-value">CNC 6061 Aluminum</div>
        </div>
        <div className="spec-card">
          <div className="spec-label">Battery</div>
          <div className="spec-value">14 Hours USB-C</div>
        </div>
        <div className="spec-card">
          <div className="spec-label">Weight</div>
          <div className="spec-value">340 Grams</div>
        </div>
      </div>
    </>
  );
}

function SpecsPage() {
  const rows = [
    ['Oscillators', 'Dual thru-zero analog core + 16-bit wavetable sub'],
    ['Filter', '12dB/oct state-variable OTA filter with self-oscillation'],
    ['Audio I/O', 'Stereo 3.5mm TRS out, line-in sampler, 2x CV/Gate'],
    ['Sequencer', '64-step polymetric sequencer with parameter locks'],
    ['Connectivity', 'USB-C Audio/MIDI class compliant + TRS Type-A MIDI'],
    ['Routing Proof', 'Direct refresh on /client1/design1/specs hits this SPA cleanly'],
  ];

  return (
    <>
      <p className="kicker">Internal Subroute · /client1/design1/specs</p>
      <h1 className="title">Technical Specifications</h1>
      <p className="subtitle">
        This page proves that deep subroutes inside a level-2 Vite minisite are handled
        exclusively by the minisite itself — never colliding with the parent marketing app.
      </p>
      <div className="spec-grid">
        {rows.map(([label, value]) => (
          <div className="spec-card" key={label}>
            <div className="spec-label">{label}</div>
            <div style={{ lineHeight: 1.5, color: '#eef0f3' }}>{value}</div>
          </div>
        ))}
      </div>
    </>
  );
}

function PreorderPage() {
  const editions = [
    {
      id: 'studio',
      name: 'Studio Obsidian',
      desc: 'Anodized matte black aluminum with amber OLED and braided TRS cables.',
      price: '$690',
    },
    {
      id: 'field',
      name: 'Field Raw Edition',
      desc: 'Unfinished brushed billet aluminum, hardshell transit case, and CV breakout.',
      price: '$840',
    },
  ];
  const [selected, setSelected] = useState(editions[0].id);
  const [reserved, setReserved] = useState(false);
  const current = editions.find((e) => e.id === selected);

  return (
    <>
      <p className="kicker">Internal Subroute · /client1/design1/preorder</p>
      <h1 className="title">Batch 01 Configuration</h1>
      <p className="subtitle">
        Interactive preorder flow mockup for stakeholder walkthroughs.
      </p>

      <div className="edition-grid">
        {editions.map((ed) => (
          <button
            key={ed.id}
            type="button"
            className={`edition-btn ${selected === ed.id ? 'selected' : ''}`}
            onClick={() => {
              setSelected(ed.id);
              setReserved(false);
            }}
          >
            <h3>{ed.name}</h3>
            <p>{ed.desc}</p>
            <div className="price">{ed.price}</div>
          </button>
        ))}
      </div>

      <div className="reserve-bar">
        <div>
          <div className="spec-label">Selected Configuration</div>
          <strong>
            {current.name} — {current.price}
          </strong>
        </div>
        <button
          type="button"
          className="btn-amber"
          onClick={() => setReserved(true)}
        >
          {reserved ? 'Mock Reservation Logged ✓' : 'Reserve Mock Slot'}
        </button>
      </div>
    </>
  );
}

export default function App() {
  const location = useLocation();

  return (
    <>
      <div className="agency-banner">
        <span>
          <a href="/client1">← Back to noslop.design/client1</a>
        </span>
        <span>
          Standalone Vite App · Base: /client1/design1/ · Active: {location.pathname}
        </span>
      </div>

      <div className="wrap">
        <header className="header">
          <Link className="logo" to="/">
            <span className="led" />
            KRONOS-01
          </Link>
          <nav className="nav">
            <NavLink to="/" end>
              Overview
            </NavLink>
            <NavLink to="/specs">Specs</NavLink>
            <NavLink to="/preorder">Preorder</NavLink>
          </nav>
        </header>

        <main className="content">
          <Routes>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/specs" element={<SpecsPage />} />
            <Route path="/preorder" element={<PreorderPage />} />
          </Routes>
        </main>
      </div>
    </>
  );
}
