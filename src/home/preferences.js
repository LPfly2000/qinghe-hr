import { useEffect, useState } from 'react'

export const prefName = (data, name) =>
  [
    'qh.v2',
    data.drill ? 'drill' : data.demo ? 'demo' : 'company',
    data.user.role,
    data.user.employeeId,
    name,
  ].join('.')
export function readPref(key) {
  try {
    return JSON.parse(localStorage.getItem(key))
  } catch {
    return null
  }
}
export function setPref(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

// Listen only for the active identity. A storage clear restores defaults, never another account.
export function useSharedPref(data, name, onChange) {
  const key = prefName(data, name)
  useEffect(() => {
    function changed(event) {
      if (event.key === key || event.key === null) onChange(readPref(key))
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [key, onChange])
}
export function useShortcutPrefs(data) {
  const key = prefName(data, 'actions')
  const pinKey = prefName(data, 'pin')
  const [saved, save] = useState(() => readPref(key))
  const [pinned, setPinned] = useState(() => readPref(pinKey) === true)
  const [local, warn] = useState(false)
  const [localPin, warnPin] = useState(false)
  useSharedPref(data, 'actions', save)
  useSharedPref(data, 'pin', setPinned)
  return {
    saved,
    pinned: pinned === true,
    local: local || localPin,
    pin(value) {
      setPinned(value)
      warnPin(!setPref(pinKey, value))
    },
    commit(keys) {
      save(keys)
      warn(!setPref(key, keys))
    },
  }
}
