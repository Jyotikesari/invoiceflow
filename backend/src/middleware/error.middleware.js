// Re-export for import
export const errorMiddleware = (err, req, res, next) => {
  // Body-parser errors can contain the entire request body and database errors
  // may contain documents, connection details, or credentials. Never log them.
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Malformed JSON request' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Request body too large' });
  }

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    const messages = Object.values(err.errors).map(e => {
      // Cast and enum diagnostics include the original submitted value. Keep the
      // field label useful without reflecting private input or stored data.
      if (e.name === 'CastError' || e.kind === 'enum') {
        const field = typeof e.path === 'string' && /^[a-zA-Z0-9_.]+$/.test(e.path) ? e.path : 'field';
        return 'Invalid value for ' + field;
      }
      return e.message;
    });
    return res.status(400).json({ message: 'Validation error', errors: messages });
  }

  // Mongoose duplicate key error
  if (err.code === 11000) {
    const field = Object.keys(err.keyValue ?? {})[0];
    return res.status(409).json({ message: field ? `${field} already exists` : 'Record already exists' });
  }

  // Cast error (invalid ObjectId)
  if (err.name === 'CastError') {
    return res.status(404).json({ message: 'Resource not found' });
  }

  const status = Number.isInteger(err.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
  if (status >= 500) {
    console.error('Unexpected server error (HTTP ' + status + ')');
    return res.status(status).json({ message: 'Internal server error' });
  }
  res.status(status).json({ message: err.message || 'Request failed' });
};
