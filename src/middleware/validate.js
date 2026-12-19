import { ApiError } from '../utils/helpers.js';

// validate(schema, 'body' | 'query' | 'params')
// Parsed values replace req.body / req.params, or land in req.validQuery for queries.
export const validate = (schema, source = 'body') => (req, _res, next) => {
  let input = req[source] ?? {};
  if (source === 'query') {
    input = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== '' && v !== undefined));
  }
  const result = schema.safeParse(input);
  if (!result.success) {
    const errors = {};
    for (const issue of result.error.issues) {
      const key = issue.path.join('.') || 'form';
      if (!errors[key]) errors[key] = issue.message;
    }
    return next(new ApiError(400, Object.values(errors)[0] || 'Validation failed', errors));
  }
  if (source === 'query') req.validQuery = result.data;
  else req[source] = result.data;
  next();
};
