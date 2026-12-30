// The production workspace context is deliberately absent from the demo bundle.
const workspace = Object.freeze({ can: () => false, hidden: Object.freeze([]), shared: true, currency: 'INR' });
export const useWorkspace = () => workspace;
