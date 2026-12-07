function isApiRequest(req) {
  return (req.originalUrl || req.path || '').startsWith('/api/');
}

function requireAuth(req, res, next) {
  if (!req.session || !req.session.user) {
    if (isApiRequest(req)) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    return res.redirect('/logon');
  }
  next();
}

function requireGroup(...allowedGroups) {
  return (req, res, next) => {
    if (!req.session || !req.session.user) {
      if (isApiRequest(req)) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      return res.redirect('/logon');
    }
    const userGroups = req.session.user.groups || [];
    const hasAccess = allowedGroups.some(group => userGroups.includes(group));
    if (!hasAccess) {
      if (isApiRequest(req)) {
        return res.status(403).json({ error: 'Insufficient group permissions' });
      }
      return res.status(403).render('home', {
        user: req.session.user,
        error: 'Access Denied: You do not belong to the required Oracle IDCS group.'
      });
    }
    next();
  };
}

module.exports = { requireAuth, requireGroup };
