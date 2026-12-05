const appJson = require('./app.json');

module.exports = () => {
  const base = appJson.expo || {};
  return {
    ...base,
    android: {
      ...(base.android || {}),
      googleServicesFile: process.env.GOOGLE_SERVICES_JSON || base.android?.googleServicesFile || './google-services.json',
    },
  };
};
