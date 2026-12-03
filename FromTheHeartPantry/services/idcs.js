const axios = require('axios');
const config = require('../config/environments');

const ALLOWED_GROUPS = [
  'Database_Administrator',
  'Client_List_Administrator',
  'Client_List',
  'Assistance_Provided',
  'Distributor',
  'Reports',
  'Items'
];

async function authenticateUser(username, password) {
  const baseUrl = config.idcs.regionalUrl || config.idcs.domainUrl;
  const basicAuth = Buffer.from(`${config.idcs.clientId}:${config.idcs.clientSecret}`).toString('base64');

  const tokenParams = new URLSearchParams();
  tokenParams.append('grant_type', 'password');
  tokenParams.append('username', username);
  tokenParams.append('password', password);
  tokenParams.append('scope', 'urn:opc:idm:__myscopes__');

  const userTokenResp = await axios.post(`${baseUrl}/oauth2/v1/token`, tokenParams, {
    headers: {
      'Authorization': `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    }
  });

  const userAccessToken = userTokenResp.data.access_token;

  let userProfile;
  try {
    const meResp = await axios.get(`${baseUrl}/admin/v1/Me?attributes=groups.display`, {
      headers: { 'Authorization': `Bearer ${userAccessToken}` }
    });
    userProfile = meResp.data;
  } catch (err) {
    const svcParams = new URLSearchParams();
    svcParams.append('grant_type', 'client_credentials');
    svcParams.append('scope', 'urn:opc:idm:__myscopes__');

    const svcTokenResp = await axios.post(`${baseUrl}/oauth2/v1/token`, svcParams, {
      headers: {
        'Authorization': `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    });

    const userSearchResp = await axios.get(
      `${baseUrl}/admin/v1/Users?filter=userName eq "${encodeURIComponent(username)}"`,
      { headers: { 'Authorization': `Bearer ${svcTokenResp.data.access_token}` } }
    );
    userProfile = userSearchResp.data.Resources?.[0];
  }

  if (!userProfile) {
    throw new Error('Unable to retrieve user profile from Oracle Identity Management.');
  }

  const rawGroups = (userProfile.groups || []).map(g => g.display);
  const authorizedGroups = rawGroups.filter(g => ALLOWED_GROUPS.includes(g));

  return {
    id: userProfile.id,
    username: userProfile.userName,
    displayName: userProfile.displayName || userProfile.name?.formatted || username,
    groups: authorizedGroups
  };
}

module.exports = { authenticateUser, ALLOWED_GROUPS };
