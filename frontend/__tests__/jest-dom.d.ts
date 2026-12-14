// Makes the @testing-library/jest-dom matchers (toBeInTheDocument, …)
// visible to TypeScript in the tests. The runtime import lives in
// jest.setup.js; this file only carries the type augmentation.
import '@testing-library/jest-dom';
