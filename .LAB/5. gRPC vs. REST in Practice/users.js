const sampleUser = {
  user_id: 'u-42',
  name: 'Anika Rahman',
  email: 'anika@example.com',
  created_at: '2024-03-15T08:42:11Z',
  preferences: {
    theme: 'dark',
    language: 'en-US',
    email_opt_in: true,
    page_size: 25,
  },
  tags: ['beta-tester', 'newsletter', 'power-user', 'founding-member'],
};

const users = new Map([[sampleUser.user_id, sampleUser]]);

module.exports = { sampleUser, users };
