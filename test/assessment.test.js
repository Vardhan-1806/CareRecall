import test from 'node:test';
import assert from 'node:assert/strict';
import { assessResponse } from '../lib/assessment.js';

const instruction = 'Take the prescribed medicine after breakfast.';

test('accepts an answer that includes the confirmed timing', () => {
  assert.equal(assessResponse(instruction, 'After breakfast'), 'understood');
});

test('flags the opposite timing as a possible mix-up', () => {
  assert.equal(assessResponse(instruction, 'Before breakfast'), 'needs-clarification');
});

test('does not accept an answer that mentions timing words in the wrong order', () => {
  assert.equal(assessResponse(instruction, 'After the medicine, before breakfast'), 'needs-clarification');
});

test('treats an incomplete answer as unclear', () => {
  assert.equal(assessResponse(instruction, "I don't know"), 'unclear');
});

test('does not claim understanding for wording outside the demo rule', () => {
  assert.equal(assessResponse('Take one tablet after dinner.', 'After dinner'), 'unclear');
});

test('treats an empty answer as unclear', () => {
  assert.equal(assessResponse(instruction, ''), 'unclear');
});
