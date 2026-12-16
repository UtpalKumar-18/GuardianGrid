import React, { createContext, useContext, useState, useEffect } from 'react';
import { fetchMeWithRetry } from '../utils/authFetch';

const AdminAuthContext = createContext(null);

export const AdminAuthProvider = ({ children }) => {
  const [adminUser, setAdminUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchMe = async () => {
    try {
      setLoading(true);
      const res = await fetchMeWithRetry();
      if (res.ok) {
        const data = await res.json();
        if (data.user?.role === 'admin') {
          setAdminUser(data.user);
          setError(null);
        } else {
          setAdminUser(null);
          setError('Access denied: Account does not have Safety Authority Admin role');
        }
      } else if (res.status === 401 || res.status === 403) {
        setAdminUser(null);
      }
    } catch (err) {
      // Keep existing adminUser state on transient network failure during restart
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMe();
  }, []);

  const login = async (email, password) => {
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Admin login failed');
      }

      if (data.user.role !== 'admin') {
        // Logout non-admin login attempt on admin portal
        await fetch('/api/auth/logout', { method: 'POST' });
        throw new Error('Access denied: User does not have Admin privileges');
      }

      setAdminUser(data.user);
      return data.user;
    } catch (err) {
      setError(err.message);
      throw err;
    }
  };

  const logout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch (err) {
      console.error('Admin logout error:', err);
    } finally {
      setAdminUser(null);
    }
  };

  return (
    <AdminAuthContext.Provider value={{ adminUser, loading, error, login, logout, fetchMe }}>
      {children}
    </AdminAuthContext.Provider>
  );
};

export const useAdminAuth = () => {
  const context = useContext(AdminAuthContext);
  if (!context) {
    throw new Error('useAdminAuth must be used within an AdminAuthProvider');
  }
  return context;
};
