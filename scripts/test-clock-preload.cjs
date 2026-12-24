// Test-only: load with NODE_OPTIONS="--require ./scripts/test-clock-preload.cjs" and TEST_NOW=<ISO time> to start the
// server's clock at that moment (it keeps running from there). Never use in production.
const Real = Date;
const offset = Real.parse(process.env.TEST_NOW) - Real.now();
if (!Number.isFinite(offset)) throw new Error('TEST_NOW is not a time');
class TestDate extends Real {
  constructor(...args) {
    if (args.length) super(...args);
    else super(Real.now() + offset);
  }
  static now() {
    return Real.now() + offset;
  }
}
globalThis.Date = TestDate;
