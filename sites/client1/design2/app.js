const FINISHES = {
  cedar: {
    label: 'Kiln-Dried Red Cedar · Matte Oil',
    gradient: 'linear-gradient(135deg, #7f4f36 0%, #4b2d1f 100%)',
    note: 'Warm acoustic absorption (NRC 0.85) with natural timber grain.',
  },
  limestone: {
    label: 'Honed Jura Limestone · Mineral Wash',
    gradient: 'linear-gradient(135deg, #b7ad9c 0%, #7d7567 100%)',
    note: 'Thermal mass desk surfaces milled for silent cable routing.',
  },
  moss: {
    label: 'Preserved Nordic Moss · Acoustic Panel',
    gradient: 'linear-gradient(135deg, #2d5139 0%, #162b1f 100%)',
    note: 'Zero-maintenance modular wall inserts for studio focus rooms.',
  },
};

const moodBtn = document.querySelector('[data-mood-toggle]');
if (moodBtn) {
  moodBtn.addEventListener('click', () => {
    const isDusk = document.body.dataset.mood === 'dusk';
    document.body.dataset.mood = isDusk ? 'daylight' : 'dusk';
    moodBtn.textContent = isDusk ? 'Lighting: Daylight' : 'Lighting: Dusk';
  });
}

const preview = document.querySelector('[data-swatch-preview]');
const note = document.querySelector('[data-swatch-note]');
const swatchButtons = document.querySelectorAll('[data-finish]');

function applyFinish(key) {
  const item = FINISHES[key];
  if (!item || !preview || !note) return;
  preview.style.background = item.gradient;
  preview.textContent = item.label;
  note.textContent = item.note;
  swatchButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.finish === key);
  });
}

swatchButtons.forEach((btn) => {
  btn.addEventListener('click', () => applyFinish(btn.dataset.finish));
});

if (swatchButtons.length > 0) {
  applyFinish('moss');
}
