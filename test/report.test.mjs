import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportPrompt, parseReport, reportFacts } from '../src/report.js';
import { sampleWorkouts } from '../src/store.js';

const day = '2026-12-01';
const week = sampleWorkouts(new Date(`${day}T12:00:00`));
const checkIn = { date: day, sleep: 7, soreness: 3, energy: 'okay', notes: [] };
const prompt = buildReportPrompt(week, checkIn, day);
const facts = reportFacts(week, day);
const reply = sections => JSON.stringify({ overview: ['3 workouts, 125 minutes; legs got the most time (50 minutes).'],
  injury: ['Heavy squats load the lower back: brace your core and keep the bar path vertical.'],
  direction: ['Add upper pull and core work this week.'], tryNext: ['Band rows build the upper back you have not trained yet.'], ...sections });

test('report facts come from the last 7 days: totals, hard sessions, untrained areas, no back-to-back hard days', () => {
  assert.equal(facts.workouts, 3);
  assert.equal(facts.totalMinutes, 125);
  assert.deepEqual(facts.hardSessions.map(item => item.area), ['upper push', 'legs']);
  assert.equal(facts.backToBackHardDays, false);
  assert.deepEqual(facts.untrainedAreas, ['upper pull', 'core']);
  assert.match(prompt, /never say the user has an injury/);
  assert.match(prompt, /<workout_data>.*squats 5×5 heavy.*<\/workout_data>/);
});

test('report keeps valid items and drops medical claims, invented numbers, wrong claims and overlong items', () => {
  assert.equal(parseReport(reply(), prompt, day, facts, checkIn).overview[0], '3 workouts, 125 minutes; legs got the most time (50 minutes).');
  const report = parseReport(reply({
    overview: ['You trained 400 minutes this week.', '3 workouts this week.'],
    injury: ['You have a strain in your knee.', 'Take ibuprofen after squats.', 'Back-to-back hard days raise fatigue.', 'High soreness after leg day calls for care.', 'Bench press loads the shoulders: keep the shoulder blades set.'],
    direction: ['Upper push and upper push are balanced.', 'Train core twice.'],
    tryNext: ['x'.repeat(241), 'Planks build the core you have not trained yet.'],
  }), prompt, day, facts, checkIn);
  assert.deepEqual(report.overview, ['3 workouts this week.']);
  assert.deepEqual(report.injury, ['Bench press loads the shoulders: keep the shoulder blades set.']);
  assert.deepEqual(report.direction, ['Train core twice.']);
  assert.deepEqual(report.tryNext, ['Planks build the core you have not trained yet.']);
  assert.throws(() => parseReport(reply({ injury: ['You have tendinitis.'] }), prompt, day, facts, checkIn), /incomplete/);
  assert.throws(() => parseReport('not json', prompt, day), /incomplete/);
});
