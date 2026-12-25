'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

Object.assign(process.env, {
  ENV_FILE: '/nonexistent', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-home-')),
  PUBLIC_URL: 'https://loyalty.test', ADMIN_PASSWORD: 'admin-pass-123',
});
const request = require('supertest');
const app = require('../src/server');
const settings = require('../src/settings');

test('home page is indexable and names the wallet and points', async () => {
  const r = await request(app).get('/').expect(200);
  assert.match(r.text, /<title>محفظة ونقاط سيل سنتر/);
  assert.match(r.text, /محفظة سيل سنتر/);
  assert.match(r.text, /<meta name="google-site-verification" content="tEiqdTGYccQPIYJtTh-WcGHVyA0T-Lnxipe_2NYCRRc">/);
  assert.match(r.text, /نقاط سيل سنتر/);
  assert.match(r.text, /rel="canonical" href="https:\/\/loyalty\.test\/"/);
  assert.ok(r.text.replace(/\u00a0/g, ' ').includes(settings.getAll().rewardTitle));
  assert.doesNotMatch(r.text, /\{\{|noindex|undefined/);
  assert.equal(r.headers['x-robots-tag'], undefined);
});

test('robots.txt and sitemap list only public pages', async () => {
  const robots = await request(app).get('/robots.txt').expect(200);
  assert.match(robots.text, /Sitemap: https:\/\/loyalty\.test\/sitemap\.xml/);
  const map = await request(app).get('/sitemap.xml').expect(200);
  assert.deepEqual([...map.text.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]), ['https://loyalty.test/', 'https://loyalty.test/join']);
});

test('customer cards and staff pages stay out of search engines', async () => {
  const j = await request(app).post('/api/join').send({ name: 'زبون', phone: '0591234567' }).expect(201);
  for (const p of ['', '/qr.svg', '/strip.png', '/manifest.webmanifest']) {
    const r = await request(app).get(j.body.cardUrl + p).expect(200);
    assert.match(r.headers['x-robots-tag'], /noindex/, p);
  }
  for (const p of ['/admin', '/cashier', '/poster']) assert.match((await request(app).get(p).expect(200)).text, /name="robots" content="noindex"/);
});

test('store banners load on the store site, other assets stay same-origin', async () => {
  const b = await request(app).get('/assets/store/sc-loyal-b1.png').expect(200);
  assert.equal(b.headers['cross-origin-resource-policy'], 'cross-origin');
  assert.equal(b.headers['access-control-allow-origin'], '*');
  const l = await request(app).get('/assets/logo-h-orange.png').expect(200);
  assert.equal(l.headers['access-control-allow-origin'], undefined);
});
