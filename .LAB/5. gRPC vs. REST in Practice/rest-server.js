const express = require('express');
const { users } = require('./users');

const app = express();
const port = 3000;

app.get('/users/:id', (req, res) => {
  const user = users.get(req.params.id);
  if (!user) {
    return res.status(404).json({ error: 'not_found' });
  }

  res.json(user);
});

app.listen(port, '127.0.0.1', () => {
  console.log(`REST listening on http://127.0.0.1:${port}`);
});
