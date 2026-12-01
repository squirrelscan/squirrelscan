// Bun test preload (see bunfig.toml): bun 1.4 has no bunfig `timeout` key, so the
// suite-wide per-test default is set here. Bun's own 5 s default fails random
// tests on loaded CI runners (#2438). A test that asserts short timing passes its
// own tighter timeout to `test()`, which wins over this default.
import { setDefaultTimeout } from "bun:test";

setDefaultTimeout(30_000);
