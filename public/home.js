'use strict';
{
  const dots = $('#dots');
  renderDots(dots, +dots.dataset.on, +dots.dataset.of, false);
  let saved = null;
  try { saved = localStorage.getItem('sc_card'); } catch { /* storage blocked */ }
  if (saved) {
    $('#openCard').href = `/c/${encodeURIComponent(saved)}`;
    $('#openCard').classList.remove('hidden');
    $('#join').classList.add('hidden');
  }
}
