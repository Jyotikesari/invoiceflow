// Keep only known route shapes, never request query strings, parameter values,
// or unexpected path segments. The same filter also covers historical logs.
const routes = [
  '/api/auth/logout', '/api/auth/logout-all', '/api/auth/change-password',
  '/api/clients', '/api/clients/:id', '/api/clients/:id/archive',
  '/api/invoices', '/api/invoices/:id', '/api/invoices/:id/send', '/api/invoices/:id/void',
  '/api/invoices/:id/payments', '/api/invoices/payments/:id/reverse', '/api/invoices/:id/reminders',
  '/api/invoices/:id/checkout', '/api/invoices/:id/confirm', '/api/invoices/:id/stop',
  '/api/finance/expenses', '/api/finance/expenses/:id',
  '/api/workspace/business', '/api/workspace/members', '/api/workspace/members/:id',
  '/api/workspace/preferences', '/api/admin/users/:id/status',
  '/api/quotes', '/api/quotes/:id', '/api/quotes/:id/convert',
].map(path => ({
  path,
  // All route literals are defined above; only the parameter segment is dynamic.
  pattern: new RegExp('^' + path.replace(':id', '[^/]+') + '/?$'),
})).sort((a,b) => a.path.includes(':id') - b.path.includes(':id'));

export function safeAuditPath(value) {
  if (typeof value !== 'string' || value.length > 180) return '/api/[unmatched]';
  const path = value.split('?')[0];
  return routes.find(route => route.pattern.test(path))?.path ?? '/api/[unmatched]';
}
