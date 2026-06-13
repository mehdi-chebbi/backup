import React from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from '@/contexts/auth';
import { ProtectedRoute, AdminRoute } from '@/components/common/protected-route';
import { AppLayout } from '@/components/layout/app-layout';
import { LoginPage } from '@/pages/login';
import { DashboardPage } from '@/pages/dashboard';
import { UsersPage, UserDetailPage } from '@/pages/users';
import { UpdatesPage } from '@/pages/updates';
import { DnsPage } from '@/pages/dns';
import { SettingsPage } from '@/pages/settings';

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          >
            <Route index element={<DashboardPage />} />
            <Route path="users" element={<UsersPage />} />
            <Route path="users/:uuid" element={<UserDetailPage />} />
            <Route path="updates" element={<UpdatesPage />} />
            <Route path="dns" element={<DnsPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
