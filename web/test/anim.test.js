// node web/test/anim.test.js : keyframe interpolation matches After Effects behaviour
const assert = require('assert');
const A = require('../anim.js');
const near = (a, b, e, msg) => assert(Math.abs(a - b) < (e || 1e-3), `${msg}: ${a} vs ${b}`);

// linear
let keys = [];
A.setKey(keys, 0, 0); A.setKey(keys, 10, 100);
near(A.evaluate(keys, 5), 50, 1e-9, 'linear midpoint');
near(A.evaluate(keys, -3), 0, 1e-9, 'before first key holds');
near(A.evaluate(keys, 99), 100, 1e-9, 'after last key holds');

// replace instead of duplicate
A.setKey(keys, 10, 80);
assert.strictEqual(keys.length, 2, 'setKey on existing frame replaces');
near(A.evaluate(keys, 10), 80, 1e-9, 'replaced value');

// insert keeps order
A.setKey(keys, 4, 10);
assert.deepStrictEqual(keys.map(k => k.f), [0, 4, 10], 'sorted');

// hold
keys = []; A.setKey(keys, 0, 1); A.setKey(keys, 10, 9);
A.toggleHold(keys[0]);
near(A.evaluate(keys, 9.9), 1, 1e-9, 'hold keeps value until next key');
A.toggleHold(keys[0]);
near(A.evaluate(keys, 5), 5, 1e-9, 'toggle hold back to linear');

// easy ease: symmetric S-curve, flat at both ends, exact midpoint
keys = []; A.setKey(keys, 0, 0); A.setKey(keys, 24, 100);
keys.forEach(k => A.easyEase(k));
near(A.evaluate(keys, 12), 50, 1e-3, 'easy ease midpoint');
assert(A.evaluate(keys, 2) < 2, 'eased start is slow');
assert(A.evaluate(keys, 22) > 98, 'eased end is slow');
let prev = -1;
for (let f = 0; f <= 24; f += 0.25) { const v = A.evaluate(keys, f); assert(v >= prev - 1e-9, 'monotonic'); prev = v; }

// handle drag sets speed + influence and mirrors speed when continuous
const k0 = keys[0];
A.setHandle(k0, 'out', 12, 60, 24);
near(k0.easeOut.influence, 0.5, 1e-9, 'influence from handle x');
near(k0.easeOut.speed, 5, 1e-9, 'speed from handle slope');
const h = A.handlePos(keys, 0, 'out');
near(h.f, 12, 1e-9, 'handle frame'); near(h.v, 60, 1e-9, 'handle value');

// influence is clamped so x(t) stays monotonic
A.setHandle(k0, 'out', 500, 0, 24);
assert(k0.easeOut.influence <= 1, 'influence clamped');

console.log('ANIM_OK');
