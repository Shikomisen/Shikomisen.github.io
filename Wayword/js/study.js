/**
 * study.js — the flashcard session, in all three directions.
 *
 *   recognition — the target language (furigana per mode) and its audio;
 *                 flip for the meaning, notes and register
 *   production  — the meaning only: say it out loud, then flip to check
 *                 against the target language and its audio
 *   listening   — the audio only, played as the card appears; flip to see
 *                 what was said and what it means
 *
 * Grading feeds SM-2 the same way in every direction. A missed card (No
 * idea) comes back later in the same session rather than disappearing for
 * ten minutes, up to MAX_MISSES times; then it waits for the next review.
 * Phrases, words, sentences and characters all come through here.
 */

import { loadContent } from './content.js';
import * as deck from './deck.js';
import * as srs from './srs.js';
import * as audio from './audio.js';
import { go, languageName } from './course.js';
import { t, formatInterval } from './i18n.js';
import {
  el, clear, toast, targetNode, meaningNode, notesBlock, tagRow, audioButton, registerBadge, politeBlock,
  furiganaMode, romajiNode, readableToggle, wordDetails,
} from './render.js';
import { playItem, studySettings, toggleStrip } from './shared.js';
import { inStyle, comparison } from './quick.js';

// How often one card can be missed in a session before it's set aside: seen
// three times with its answer is enough for one sitting (README §7.2).
export const MAX_MISSES = 3;

export async function runSession(root, queue, { exitTo }) {
  const { phrases, features, course } = await loadContent();
  let s = await studySettings();
  const total = queue.length;
  let done = 0; // answers given, repeats included: the summary at the end
  let finished = 0; // cards that have left the session (passed, or set aside): the counter
  const misses = new Map(); // card id → times missed in this session
  let flipped = false;
  let grading = false;
  let heard = null; // the listening card whose audio has already played
  const cards = [...queue];

  const view = el('div', { class: 'screen study' });
  root.append(view);

  async function draw() {
    if (!cards.length) return finish();
    const card = cards[0];
    const raw = phrases.get(srs.itemIdOf(card));
    if (!raw) { cards.shift(); return draw(); } // content removed under us
    clear(view);

    // Re-read settings each draw so the inline toggles take effect immediately.
    s = await studySettings();
    const item = inStyle(raw, s);
    const dir = srs.dirOf(card);
    const previews = srs.gradePreviews(card, Date.now(), formatInterval);
    const furigana = furiganaMode(s, item);
    const target = () => [
      targetNode(item, { furigana }),
      romajiNode(item, s),
    ];
    const extras = () => [
      comparison(item, s),
      politeBlock(item, s, playItem),
      wordDetails(item, s),
      notesBlock(item),
      readableToggle(item, s, async (on) => { await deck.setReadable(item.id, on); draw(); }),
      tagRow(item),
    ];

    let front;
    let back;
    if (dir === srs.DIR.PRODUCTION) {
      front = [
        el('p', { class: 'prompt muted' }, t('study.sayIt', { lang: languageName(course.target, course.speaker) })),
        meaningNode(item, { big: true }),
      ];
      back = [...target(), audioButton(item, playItem), ...extras()];
    } else if (dir === srs.DIR.LISTENING) {
      front = [
        el('p', { class: 'prompt muted' }, t('study.listenPrompt')),
        el('div', { class: 'listen-row' },
          el('button', {
            class: 'btn listen-btn', type: 'button',
            onclick: (e) => { e.stopPropagation(); playItem(item); },
          }, t('study.playAgain')),
          el('button', {
            class: 'btn listen-btn listen-slow', type: 'button',
            onclick: (e) => { e.stopPropagation(); playItem(item, { rate: audio.SLOW }); },
          }, t('study.playSlow'))),
      ];
      back = [...target(), meaningNode(item, { big: true }), ...extras()];
    } else {
      front = [...target(), audioButton(item, playItem)];
      back = [meaningNode(item, { big: true }), ...extras()];
    }

    // Native append() would print a null child as the text "null" (a course
    // with no reading aids has no toggle strip), so drop the gaps first.
    // Missed cards still to come back (the one on screen included, if it's one).
    const comingBack = cards.filter((c) => misses.has(c.id)).length;
    view.append(...[
      el('div', { class: 'study-top' },
        el('a', { class: 'back-link', href: exitTo }, '✕'),
        el('div', { class: 'bar' }, el('div', { class: 'bar-fill', style: `width:${(finished / total) * 100}%` })),
        el('span', { class: 'muted small study-count' }, `${finished}/${total}`),
        comingBack
          ? el('span', { class: 'muted small study-again', title: t('study.comingBack', { n: comingBack }), 'aria-label': t('study.comingBack', { n: comingBack }) },
              `↻ ${comingBack}`)
          : null),

      el('div', {
        class: `study-card dir-${dir} ${flipped ? 'flipped' : ''}`,
        onclick: () => { if (!flipped) { flipped = true; draw(); } },
      },
        el('div', { class: 'card-cat muted small' },
          misses.has(card.id) ? el('span', { class: 'repeat-label' }, `↻ ${t('study.repeat')} · `) : null,
          item.categoryTitle, item.register ? " " : null, registerBadge(item),
          card.kind === srs.KIND.CHARACTER ? null : el('span', { class: `dir-label dir-label-${dir}` }, t(`dir.${dir}`))),
        ...front.filter(Boolean),
        flipped
          ? el('div', { class: 'study-back' }, ...back.filter(Boolean))
          : el('p', { class: 'muted tap-hint' }, t('study.tapToReveal'))),

      toggleStrip(draw, features),

      flipped
        ? el('div', { class: 'grade-row' },
            gradeBtn('again', t('grade.again'), previews.AGAIN, srs.GRADE.AGAIN),
            gradeBtn('hard', t('grade.hard'), previews.HARD, srs.GRADE.HARD),
            gradeBtn('good', t('grade.good'), previews.GOOD, srs.GRADE.GOOD),
            gradeBtn('easy', t('grade.easy'), previews.EASY, srs.GRADE.EASY))
        : el('button', { class: 'btn btn-primary btn-lg full', onclick: () => { flipped = true; draw(); } }, t('study.showAnswer')),
    ].filter(Boolean));

    // Listening asks with the audio, so it plays as the card appears — once.
    if (dir === srs.DIR.LISTENING && !flipped && heard !== card.id) {
      heard = card.id;
      playItem(item);
    }
    // Otherwise the clip plays on reveal: the meaning's sound for
    // recognition, the answer itself for production.
    if (flipped && s.autoPlayAudio && dir !== srs.DIR.LISTENING) audio.playItem(item);
  }


  function gradeBtn(cls, label, preview, quality) {
    return el('button', { class: `btn btn-grade grade-${cls}`, onclick: () => submit(quality) },
      el('strong', {}, label), el('span', { class: 'grade-when' }, preview));
  }

  async function submit(quality) {
    // Mouse, touch and keyboard share one gate. Keep this card in the queue
    // until the save finishes, even if a second input arrives in the meantime.
    if (grading || !flipped || !cards.length) return;
    grading = true;
    const card = cards[0];
    const buttons = view.querySelectorAll('.btn-grade');
    buttons.forEach((button) => { button.disabled = true; });
    let updated;
    try {
      updated = await deck.grade(card.id, quality);
    } catch {
      buttons.forEach((button) => { button.disabled = false; });
      if (view.isConnected) toast(t('study.saveFailed'), 5000);
      return;
    } finally {
      grading = false;
    }
    cards.shift();
    done++;
    flipped = false;
    // A missed card comes back at the end of this session, not tomorrow, until
    // it's been missed MAX_MISSES times; then it waits for the next review
    // (SM-2 has made it due in ten minutes).
    const missed = updated && quality < 3 ? (misses.get(card.id) || 0) + 1 : 0;
    if (missed) misses.set(card.id, missed);
    if (missed && missed < MAX_MISSES) cards.push(updated);
    else finished++;
    draw();
  }

  async function finish() {
    document.removeEventListener('keydown', onKey);
    clear(view);
    const stats = await deck.todayStats();
    view.append(el('div', { class: 'empty-state' },
      el('h1', {}, t('study.done')),
      el('p', { class: 'lede' }, t('study.doneSummary', { done, total: stats.reviews })),
      el('button', { class: 'btn btn-primary btn-lg', onclick: () => go('/') }, t('study.backToToday'))));
  }

  // Keyboard shortcuts — desktop review is much faster with them.
  const onKey = (e) => {
    if (!view.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (grading || e.repeat || !view.querySelector('.study-card')) return;
    if (e.target?.closest?.('input, textarea')) return;
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!flipped) { flipped = true; draw(); } }
    else if (flipped && ['1', '2', '3', '4'].includes(e.key)) {
      submit([srs.GRADE.AGAIN, srs.GRADE.HARD, srs.GRADE.GOOD, srs.GRADE.EASY][Number(e.key) - 1]);
    }
  };
  document.addEventListener('keydown', onKey);

  draw();
}
