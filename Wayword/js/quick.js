// Short practice for the English-speaking Japanese course. The same expressions
// can be added to scheduled reviews, but a rehearsal never changes an interval.
import { loadContent } from './content.js';
import { link } from './course.js';
import * as deck from './deck.js';
import * as store from './store.js';
import { el, clear, audioButton, targetNode, furiganaMode, toast } from './render.js';
import { playItem, studySettings } from './shared.js';
import { t } from './i18n.js';

const labels = { together: 'Talk', work: 'Work', reading: 'Read' };
const hints = { together: 'With someone close', work: 'Polite workplace Japanese', reading: 'Signs, trains and messages' };
const styleName = settings => settings.japaneseStyle === 'kansai' ? 'Kansai' : 'Standard';

// Keep the canonical card, meaning, polite form, and scheduling identity.
export function inStyle(item, settings) {
  if (!item.kansai || settings.japaneseStyle !== 'kansai') return item;
  const { target, ruby, reading, audio, difference } = item.kansai;
  return { ...item, target, ruby, reading, audio, standard: item,
    notes: [{ label: 'Kansai', text: difference }, ...item.notes.filter(n => n.label === 'Usage')] };
}

export function comparison(item, settings) {
  if (!item.kansai) return null;
  const other = item.standard || item.kansai;
  return el('details', { class: 'quick-compare', onclick: e => e.stopPropagation() },
    el('summary', {}, item.standard ? 'Compare with Standard' : 'Compare with Kansai'),
    el('div', { class: 'quick-line' },
      targetNode(other, { furigana: furiganaMode(settings, item) }), audioButton(other, playItem)),
    !item.standard ? el('p', { class: 'small' }, item.kansai.difference) : null);
}

export function styleControl(settings, redraw, compact = false) {
  const box = el('div', { class: 'quick-style' },
    el('strong', {}, 'Japanese style'));
  const choices = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Japanese style' });
  for (const name of ['Standard', 'Kansai']) {
    const on = name === styleName(settings);
    choices.append(el('button', {
      class: 'segment' + (on ? ' is-on' : ''), type: 'button', 'aria-pressed': String(on),
      dataset: { style: name.toLowerCase() },
      onclick: async () => {
        if (on || box.dataset.busy) return;
        box.dataset.busy = '1';
        try {
          const saved = await deck.saveSettings({ japaneseStyle: name.toLowerCase() });
          if (box.isConnected) await redraw(saved);
        } catch { toast('Couldn’t save the style. Try again.'); }
        finally { delete box.dataset.busy; }
      },
    }, name));
  }
  box.append(choices);
  if (!compact) box.append(el('p', { class: 'small muted' },
    'Switch casual wording in quick practice and the Casual Speech deck, including reviews. Work stays polite. Voices are synthetic and don’t model a local accent.'));
  return box;
}

function shortcuts(content, omit) {
  return el('div', { class: 'quick-topics' }, content.quickDecks.filter(g => g.topic !== omit).map(group =>
    el('a', { class: 'btn', href: link('/quick/' + group.topic), 'aria-label': labels[group.topic] + ' · ' + hints[group.topic] },
      labels[group.topic], el('span', { 'aria-hidden': 'true' }, '›'))));
}

export async function quickStart(content, settings) {
  const days = await deck.practiceDays(content.course.id);
  return el('section', { class: 'quick-start' },
    el('div', { class: 'quick-kicker' }, el('strong', {}, 'Quick practice'),
      el('a', { href: link('/settings'), class: 'small' }, styleName(settings) + ' ›')),
    el('p', { class: 'small' }, days.at(-1) ? 'Daily goal met. Your place is saved.' : 'One line is enough for today.'),
    week(days),
    shortcuts(content));
}

export async function dailyLink() {
  const progress = (await store.get('meta', 'quick', 'en-ja')) || {};
  const met = (await deck.practiceDays('en-ja')).at(-1);
  const topic = Object.hasOwn(labels, progress.last) ? progress.last : 'together';
  return el('a', { class: 'quick-home', href: '#/en-ja/quick/' + topic },
    el('span', { class: 'quick-mark', 'aria-hidden': 'true' }, met ? '✓' : '▶'),
    el('span', {}, el('strong', {}, met ? 'Daily goal met' : 'One line of Japanese'),
      el('span', { class: 'row-sub' }, met ? 'Another line if you feel like it' : hints[topic] + ' · Start here')),
    el('span', { 'aria-hidden': 'true' }, '›'));
}

export function quickLinks(content) {
  return el('section', { class: 'quick-links' },
    el('h2', { class: 'section-title' }, 'Quick practice'),
    el('div', { class: 'card-list' }, content.quickDecks.map(group =>
      el('a', { class: 'row-card', href: link('/quick/' + group.topic) },
        el('span', { class: 'row-body' }, el('strong', {}, group.title),
          el('span', { class: 'row-sub' }, hints[group.topic] + ' · ' + group.items.length + ' lines')),
        el('span', { class: 'row-chev' }, '›')))));
}

function week(days) {
  const n = days.filter(Boolean).length;
  return el('div', { class: 'quick-week' },
    el('span', { class: 'week-dots', 'aria-hidden': 'true' }, days.map(on => el('i', { class: on ? 'met' : '' }))),
    el('span', { class: 'small muted' }, n + (n === 1 ? ' day' : ' days') + ' in the last 7'));
}

// Optional local calendar import. No notification permission or server.
export function calendarFile(time, now = new Date()) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Choose a time');
  const start = new Date(now);
  const [hour, minute] = time.split(':').map(Number);
  start.setHours(hour, minute, 0, 0);
  if (start <= now) start.setDate(start.getDate() + 1);
  const pad = n => String(n).padStart(2, '0');
  const date = String(start.getFullYear()) + pad(start.getMonth()+1) + pad(start.getDate());
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Wayword//Japanese practice//EN', 'BEGIN:VEVENT',
    'UID:one-line-ja@shikomisen.github.io', 'DTSTAMP:' + now.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z',
    'DTSTART:' + date + 'T' + time.replace(':','') + '00', 'DURATION:PT1M', 'RRULE:FREQ=DAILY',
    'SUMMARY:One line of Japanese', 'TRANSP:TRANSPARENT',
    'URL:https://shikomisen.github.io/Wayword/#/en-ja/quick',
    'DESCRIPTION:https://shikomisen.github.io/Wayword/#/en-ja/quick',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT0S', 'DESCRIPTION:One line is enough.',
    'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

function reminder() {
  const picker = el('input', { type: 'time', value: '19:00', required: true, 'aria-label': 'Daily practice time' });
  return el('details', { class: 'quick-compare' }, el('summary', {}, 'Set a daily reminder'),
    el('p', { class: 'small' }, 'Pick a time after something you already do, like having dinner. Import the file into your calendar to turn on the daily reminder.'),
    el('div', { class: 'quick-actions' }, picker, el('button', { class: 'btn btn-small', onclick: () => {
      if (!picker.reportValidity()) return;
      const href = URL.createObjectURL(new Blob([calendarFile(picker.value)], { type: 'text/calendar;charset=utf-8' }));
      const a = el('a', { href, download: 'wayword-daily.ics' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 30000);
    } }, 'Get calendar file')));
}

// A retry comes up after two other lines, without trapping a learner in a loop.
export function practiceOrder(items, saved = []) {
  const all = items.map(item => item.id);
  return [...new Set([...(Array.isArray(saved) ? saved : []), ...all])].filter(id => all.includes(id));
}

export async function renderQuick(root, topic) {
  const ns = store.namespace();
  const content = await loadContent();
  const started = await deck.isOnboarded();
  let progress = (await store.get('meta', 'quick', ns)) || {};
  let days = await deck.practiceDays(ns);
  topic ||= progress.last;
  const group = content.quickDecks.find(d => d.topic === topic) || content.quickDecks[0];
  topic = group.topic;
  const reading = topic === 'reading';
  let settings = await studySettings();
  let queue = practiceOrder(group.items, progress[topic]);
  let seen = 0, open = false, saving = false, understand = reading, achieved = false;
  const home = started ? link('/') : '#/';
  const view = el('div', { class: 'screen quick' });
  root.append(view);
  const all = () => started ? el('a', { class: 'btn full', href: link('/category/' + group.id) },
    'Browse all ' + group.items.length + ' lines') : el('a', { class: 'btn full', href: link('/') }, 'Start the full course');
  const exit = () => el('a', { class: 'back-link', href: home }, seen ? '‹ Finish for today' : '‹ Today');

  async function record(retry) {
    if (saving || !open || !view.isConnected) return;
    saving = true;
    const [id, ...rest] = queue;
    rest.splice(retry ? 2 : rest.length, 0, id);
    const next = { ...progress, [topic]: rest, last: topic };
    try {
      const before = await deck.practiceDays(ns);
      await deck.countDrills(1, ns, [['meta', 'quick', next]]);
      progress = next;
      achieved = !before.at(-1);
      days = before;
      days[6] = true;
      queue = rest;
      seen++;
      open = false;
      if (view.isConnected) draw();
    } catch {
      toast(t('study.saveFailed'));
    } finally { saving = false; }
  }

  function draw() {
    clear(view);
    if (seen === 3 || achieved) {
      view.append(el('div', { class: 'quick-complete' },
        el('div', { class: 'quick-dots' }, '✓'),
        el('h1', {}, achieved ? 'Daily goal met' : 'Three lines practised'),
        el('p', {}, 'Your place is saved. You can stop here.'),
        week(days),
        el('a', { class: 'btn btn-primary full quick-done', href: home }, 'Done for today'),
        el('button', { class: 'btn full quick-more', onclick: () => { achieved = false; if (seen === 3) seen = 0; draw(); } },
          seen === 3 ? 'Another three' : 'Try two more'),
        reminder(), all(), shortcuts(content, topic)));
      return;
    }
    const item = inStyle(content.phrases.get(queue[0]), settings);
    const variant = item.standard ? 'Kansai' : item.kansai ? 'Standard' : 'Shared wording';
    const line = (mode, sound) => el('div', { class: 'quick-line' },
      targetNode(item, { furigana: mode }), sound ? audioButton(item, playItem) : null);
    const english = () => el('p', { class: 'quick-english' }, item.meaning);
    const card = el('article', { class: 'quick-card', dataset: { item: item.id }, 'aria-live': 'polite' },
      el('div', { class: 'quick-kicker' }, el('span', {}, reading ? 'Read this' : understand ? 'What does this mean?' : 'Say it in Japanese'),
        el('span', {}, days.at(-1) ? (seen + 1) + ' / 3' : '1 / 1')),
      understand ? line(open ? 'always' : 'hidden', open || !reading) : english());
    if (open) {
      card.append(understand ? english() : line(furiganaMode(settings, item), true),
        el('p', { class: 'quick-tip' }, item.note));
      if (item.standard) card.append(el('p', { class: 'small' }, item.kansai.difference));
      if (item.kansai) card.append(comparison(item, settings));
      card.append(el('div', { class: 'quick-actions' },
        el('button', { class: 'btn', onclick: () => record(true) }, 'Try again later'),
        el('button', { class: 'btn btn-primary', onclick: () => record(false) }, 'Got it')));
    } else {
      if (!understand) card.append(el('button', { class: 'btn btn-small quick-hint', onclick: () => playItem(item, { rate: 0.75 }) }, 'Listen first'));
      card.append(el('button', { class: 'btn btn-primary full quick-reveal', onclick: () => {
        if (open) return;
        open = true;
        draw();
        if (settings.autoPlayAudio) playItem(item);
      } }, reading ? 'Show reading & meaning' : understand ? 'Show meaning' : 'Show Japanese'));
    }
    if (started || seen) view.append(exit());
    view.append(el('h1', {}, group.title));
    if (topic === 'together') {
      view.append(styleControl(settings, saved => { settings = { ...settings, ...saved }; draw(); }, true),
        el('p', { class: 'small muted' }, variant + ' · Casual speech. Synthetic voice, no regional accent.'));
    }
    view.append(card);
    if (!reading) view.append(el('button', { class: 'btn btn-ghost full', onclick: () => {
      understand = !understand; open = false; draw();
    } }, understand ? 'Practise saying it instead' : 'Practise understanding instead'));
    view.append(all());
  }
  draw();
}
