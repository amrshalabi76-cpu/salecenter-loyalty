'use strict';
// The public page people find on Google. Filled on the server, so search engines read the real reward and rules.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const settings = require('./settings');

const HTML = fs.readFileSync(path.join(config.root, 'public', 'home.html'), 'utf8');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const stamps = n => (n === 1 ? 'ختم' : n === 2 ? 'ختمين' : n <= 10 ? `${n} أختام` : `${n} ختم`);

function render() {
  const s = settings.getAll();
  const need = stamps(s.stampsRequired);
  const invoice = s.minPurchase > 0 ? `كل فاتورة بقيمة ${s.minPurchase} ₪ أو أكثر` : 'كل فاتورة';
  const branches = (s.branches || []).map(b => b.name).filter(Boolean);
  const description = `افتح محفظة سيل سنتر وشوف نقاطك. ${invoice} بتعطيك ختم، وبعد ${need} هديتك ${s.rewardTitle}. التسجيل ببلاش من جوالك.`;
  const values = {
    description,
    url: config.publicUrl,
    lead: `بطاقتك ونقاطك على جوالك. اجمع ${need} وخذ ${s.rewardTitle}.`,
    bonus: Math.min(s.signupBonus || 0, s.stampsRequired),
    required: s.stampsRequired,
    reward: s.rewardTitle,
    step1: `اكتب اسمك ورقم جوالك، وبتوصلك البطاقة فوراً${s.signupBonus > 0 ? ` ومعها ${stamps(s.signupBonus)} هدية` : ''}.`,
    step2: `اعرض البطاقة للكاشير. ${invoice} بتعطيك ختم.`,
    step3: `كمّل ${need}، وهديتك ${s.rewardTitle} ${settings.giftOn(s)}.`,
    where: branches.length > 1 ? `نفس البطاقة بتشتغل بكل فروع سيل سنتر بجنين: ${branches.join('، ')}.` : 'بمحل سيل سنتر بجنين.',
    terms: settings.fill(s.terms, s, null),
  };
  const jsonld = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'WebSite', name: 'سيل سنتر',
    alternateName: ['Sale Center', 'محفظة سيل سنتر', 'نقاط سيل سنتر'], url: `${config.publicUrl}/`, inLanguage: 'ar',
  }).replace(/</g, '\\u003c');
  return HTML.replace(/\{\{(\w+)\}\}/g, (_, k) => (k === 'jsonld' ? jsonld : esc(values[k]).replace(/ ₪/g, '\u00a0₪')));
}

const robots = () => `User-agent: *\nAllow: /\n\nSitemap: ${config.publicUrl}/sitemap.xml\n`;
const sitemap = () => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['/', '/join'].map(p => `  <url><loc>${esc(config.publicUrl + p)}</loc></url>`).join('\n')}\n</urlset>\n`;

module.exports = { render, robots, sitemap };
