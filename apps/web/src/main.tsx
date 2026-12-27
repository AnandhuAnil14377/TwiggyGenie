import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { GroupView } from './components/GroupView';
import './index.css';

// A friend's group link opens the shared cart without an account.
const groupCode = new URLSearchParams(window.location.search).get('group');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {groupCode ? <GroupView code={groupCode} /> : <App />}
  </React.StrictMode>
);
