import React from 'react';
import { colorFromString, initials } from '../utils.js';

export default function Avatar({ user, size = 36, className = '', ring = false, onClick }) {
  const name = user?.displayName || user?.username || '?';
  const bg = user?.avatarColor || colorFromString(user?.username || name);
  const style = { width: size, height: size, minWidth: size, fontSize: Math.max(10, Math.round(size * 0.36)), background: bg };
  return (
    <span
      className={`avatar ${ring ? 'avatar-ring' : ''} ${className}`}
      style={style}
      onClick={onClick}
      title={name}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      {user?.avatarUrl
        ? <img src={user.avatarUrl} alt={name} loading="lazy" />
        : <span className="avatar-initials">{initials(name)}</span>}
    </span>
  );
}
