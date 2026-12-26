const axios = require('axios');
const config = require('../config/environments');

const ALLOWED_GROUPS = [
  'Database_Administrator',
  'Client_List_Administrator',
  'Client_List',
  'Assistance_Provided',
  'Distributor',
  'Reports',
  'Items',
  'Manage_User',
  'Checkin_Clients'
];

let cachedSvcToken = null;
let cachedSvcTokenExpiresAt = 0;

function getBaseUrl() {
  return String(config.idcs.regionalUrl || config.idcs.domainUrl || '').replace(/\/+$/, '');
}

function getBasicAuthHeader() {
  return `Basic ${Buffer.from(`${config.idcs.clientId}:${config.idcs.clientSecret}`).toString('base64')}`;
}

function extractIdcsError(err, fallback = 'Oracle Identity request failed.') {
  const data = err?.response?.data;
  if (data) {
    if (typeof data.detail === 'string' && data.detail.trim()) return data.detail.trim();
    if (typeof data.error_description === 'string' && data.error_description.trim()) return data.error_description.trim();
    if (typeof data.message === 'string' && data.message.trim()) return data.message.trim();
    if (typeof data.error === 'string' && data.error.trim()) return data.error.trim();
  }
  return err?.message || fallback;
}

async function getServiceToken(forceRefresh = false) {
  if (!forceRefresh && cachedSvcToken && Date.now() < cachedSvcTokenExpiresAt) {
    return cachedSvcToken;
  }

  const baseUrl = getBaseUrl();
  const svcParams = new URLSearchParams();
  svcParams.append('grant_type', 'client_credentials');
  svcParams.append('scope', 'urn:opc:idm:__myscopes__');

  const svcTokenResp = await axios.post(`${baseUrl}/oauth2/v1/token`, svcParams, {
    headers: {
      'Authorization': getBasicAuthHeader(),
      'Content-Type': 'application/x-www-form-urlencoded'
    }
  });

  const token = svcTokenResp.data.access_token;
  const expiresInSec = Number(svcTokenResp.data.expires_in) || 3600;
  cachedSvcToken = token;
  cachedSvcTokenExpiresAt = Date.now() + Math.max(expiresInSec - 60, 30) * 1000;
  return token;
}

async function idcsRequest(method, path, { data, params } = {}, retried = false) {
  const baseUrl = getBaseUrl();
  const token = await getServiceToken(retried);
  const headers = {
    'Authorization': `Bearer ${token}`
  };
  if (data !== undefined) {
    headers['Content-Type'] = 'application/scim+json';
  }

  try {
    const resp = await axios.request({
      method,
      url: `${baseUrl}${path}`,
      headers,
      data,
      params
    });
    return resp.data;
  } catch (err) {
    if (err?.response?.status === 401 && !retried) {
      cachedSvcToken = null;
      cachedSvcTokenExpiresAt = 0;
      return idcsRequest(method, path, { data, params }, true);
    }
    throw err;
  }
}

function mapScimUser(u) {
  if (!u) return null;
  const emails = Array.isArray(u.emails) ? u.emails : [];
  const primaryEmailObj = emails.find(e => e.primary) || emails.find(e => e.type === 'work') || emails[0];
  const groups = (Array.isArray(u.groups) ? u.groups : [])
    .map(g => ({
      id: g.value,
      display: g.display || ''
    }))
    .filter(g => g.display);

  return {
    id: u.id,
    userName: u.userName || '',
    displayName: u.displayName || u.name?.formatted || `${u.name?.givenName || ''} ${u.name?.familyName || ''}`.trim() || u.userName || '',
    givenName: u.name?.givenName || '',
    familyName: u.name?.familyName || '',
    email: primaryEmailObj?.value || '',
    active: u.active !== false,
    groups: groups.filter(g => ALLOWED_GROUPS.includes(g.display)),
    otherGroups: groups.filter(g => !ALLOWED_GROUPS.includes(g.display))
  };
}

function buildEmailsPayload(email) {
  const trimmed = String(email || '').trim();
  if (!trimmed) return [];
  return [{ value: trimmed, type: 'work', primary: true }];
}

async function authenticateUser(username, password) {
  const baseUrl = getBaseUrl();

  const tokenParams = new URLSearchParams();
  tokenParams.append('grant_type', 'password');
  tokenParams.append('username', username);
  tokenParams.append('password', password);
  tokenParams.append('scope', 'urn:opc:idm:__myscopes__');

  const userTokenResp = await axios.post(`${baseUrl}/oauth2/v1/token`, tokenParams, {
    headers: {
      'Authorization': getBasicAuthHeader(),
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
    const searchData = await idcsRequest('get', '/admin/v1/Users', {
      params: {
        filter: `userName eq "${String(username).replace(/"/g, '\\"')}"`,
        attributes: 'id,userName,displayName,name,groups.display'
      }
    });
    userProfile = searchData.Resources?.[0];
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

async function listManagedGroups() {
  const filter = ALLOWED_GROUPS
    .map(name => `displayName eq "${name}"`)
    .join(' or ');

  const data = await idcsRequest('get', '/admin/v1/Groups', {
    params: {
      filter,
      attributes: 'id,displayName,description',
      count: 100
    }
  });

  const resources = Array.isArray(data?.Resources) ? data.Resources : [];
  const orderMap = new Map(ALLOWED_GROUPS.map((g, i) => [g, i]));

  return resources
    .filter(g => ALLOWED_GROUPS.includes(g.displayName))
    .map(g => ({
      id: g.id,
      displayName: g.displayName,
      description: g.description || ''
    }))
    .sort((a, b) => (orderMap.get(a.displayName) ?? 999) - (orderMap.get(b.displayName) ?? 999));
}

async function listUsers() {
  const allUsers = [];
  let startIndex = 1;
  const pageSize = 100;

  while (true) {
    const data = await idcsRequest('get', '/admin/v1/Users', {
      params: {
        startIndex,
        count: pageSize,
        attributes: 'id,userName,displayName,name,emails,active,groups.value,groups.display'
      }
    });
    const resources = Array.isArray(data?.Resources) ? data.Resources : [];
    for (const u of resources) {
      allUsers.push(mapScimUser(u));
    }

    const totalResults = Number(data?.totalResults ?? allUsers.length);
    if (resources.length === 0 || allUsers.length >= totalResults || resources.length < pageSize) {
      break;
    }
    startIndex += resources.length;
  }

  return allUsers.sort((a, b) =>
    a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' })
  );
}

async function getUserById(userId) {
  const data = await idcsRequest('get', `/admin/v1/Users/${encodeURIComponent(userId)}`, {
    params: {
      attributes: 'id,userName,displayName,name,emails,active,groups.value,groups.display'
    }
  });
  return mapScimUser(data);
}

async function setUserGroups(userId, desiredGroupIds) {
  const managedGroups = await listManagedGroups();
  const managedGroupIds = new Set(managedGroups.map(g => g.id));
  const desiredSet = new Set((desiredGroupIds || []).filter(id => managedGroupIds.has(id)));

  const currentUser = await getUserById(userId);
  const currentSet = new Set((currentUser.groups || []).map(g => g.id).filter(id => managedGroupIds.has(id)));

  const toAdd = [...desiredSet].filter(id => !currentSet.has(id));
  const toRemove = [...currentSet].filter(id => !desiredSet.has(id));

  for (const groupId of toAdd) {
    await idcsRequest('patch', `/admin/v1/Groups/${encodeURIComponent(groupId)}`, {
      data: {
        schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
        Operations: [
          {
            op: 'add',
            path: 'members',
            value: [{ value: userId, type: 'User' }]
          }
        ]
      }
    });
  }

  for (const groupId of toRemove) {
    await idcsRequest('patch', `/admin/v1/Groups/${encodeURIComponent(groupId)}`, {
      data: {
        schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
        Operations: [
          {
            op: 'remove',
            path: `members[value eq "${String(userId).replace(/"/g, '\\"')}"]`
          }
        ]
      }
    });
  }
}

async function setUserPassword(userId, password) {
  await idcsRequest('put', `/admin/v1/UserPasswordChanger/${encodeURIComponent(userId)}`, {
    data: {
      schemas: ['urn:ietf:params:scim:schemas:oracle:idcs:UserPasswordChanger'],
      password
    }
  });
}

async function createUser({ userName, givenName, familyName, displayName, email, password, active = true, groupIds = [] }) {
  const cleanUserName = String(userName || '').trim();
  const cleanGiven = String(givenName || '').trim();
  const cleanFamily = String(familyName || '').trim();
  const cleanDisplay = String(displayName || '').trim() || `${cleanGiven} ${cleanFamily}`.trim() || cleanUserName;
  const cleanEmail = String(email || '').trim();

  const payload = {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
    userName: cleanUserName,
    name: {
      givenName: cleanGiven,
      familyName: cleanFamily
    },
    displayName: cleanDisplay,
    emails: buildEmailsPayload(cleanEmail),
    active: Boolean(active)
  };

  if (password) {
    payload.password = String(password);
  }

  const created = await idcsRequest('post', '/admin/v1/Users', { data: payload });

  if (Array.isArray(groupIds) && groupIds.length > 0 && created?.id) {
    await setUserGroups(created.id, groupIds);
  }

  return getUserById(created.id);
}

async function updateUser(userId, { userName, givenName, familyName, displayName, email, password, active, groupIds }) {
  const operations = [];

  if (userName !== undefined) {
    const cleanUserName = String(userName || '').trim();
    if (cleanUserName) {
      operations.push({ op: 'replace', path: 'userName', value: cleanUserName });
    }
  }
  if (givenName !== undefined) {
    operations.push({ op: 'replace', path: 'name.givenName', value: String(givenName || '').trim() });
  }
  if (familyName !== undefined) {
    operations.push({ op: 'replace', path: 'name.familyName', value: String(familyName || '').trim() });
  }
  if (displayName !== undefined) {
    const cleanDisplay = String(displayName || '').trim();
    if (cleanDisplay) {
      operations.push({ op: 'replace', path: 'displayName', value: cleanDisplay });
    }
  }
  if (email !== undefined) {
    operations.push({ op: 'replace', path: 'emails', value: buildEmailsPayload(email) });
  }
  if (active !== undefined) {
    operations.push({ op: 'replace', path: 'active', value: Boolean(active) });
  }

  if (operations.length > 0) {
    await idcsRequest('patch', `/admin/v1/Users/${encodeURIComponent(userId)}`, {
      data: {
        schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
        Operations: operations
      }
    });
  }

  if (password) {
    await setUserPassword(userId, String(password));
  }

  if (Array.isArray(groupIds)) {
    await setUserGroups(userId, groupIds);
  }

  return getUserById(userId);
}

async function deleteUser(userId) {
  await idcsRequest('delete', `/admin/v1/Users/${encodeURIComponent(userId)}`);
}

module.exports = {
  authenticateUser,
  listUsers,
  getUserById,
  listManagedGroups,
  createUser,
  updateUser,
  deleteUser,
  setUserGroups,
  extractIdcsError,
  ALLOWED_GROUPS
};
