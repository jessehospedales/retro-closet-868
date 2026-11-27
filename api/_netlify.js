// Runs an unchanged Netlify-style handler ({ httpMethod, queryStringParameters,
// body } → { statusCode, headers, body }) as a Vercel Node function. The real
// logic stays in netlify/functions/, so the tests and Netlify keep working too.
module.exports = (handler) => async (req, res) => {
  const body =
    req.body == null ? '' : typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
  const r = await handler({
    httpMethod: req.method,
    queryStringParameters: req.query || {},
    headers: req.headers,
    body,
  });
  for (const [k, v] of Object.entries(r.headers || {})) res.setHeader(k, v);
  res.status(r.statusCode).send(r.body ?? '');
};
