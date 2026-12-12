import { configure } from "@testing-library/react";

// Lazy admin routes compile their chunk on first import; under a full parallel run that can exceed
// Testing Library's 1 s default for findBy*, so give async queries 3 s (still under the 5 s test timeout).
const ASYNC_UTIL_TIMEOUT_MS = 3000;

configure({ asyncUtilTimeout: ASYNC_UTIL_TIMEOUT_MS });
