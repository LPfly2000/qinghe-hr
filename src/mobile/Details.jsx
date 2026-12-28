import React, { lazy } from 'react'
const Personal = lazy(() => import('./Personal'))
const Community = lazy(() => import('./Community'))
const Applications = lazy(() => import('./Applications'))
const Attendance = lazy(() => import('./Attendance'))
const Account = lazy(() => import('./Account'))
const OrgForms = lazy(() => import('./OrgForms'))
export default function Details(props) {
  const { page } = props
  const View =
    page === 'apps'
      ? OrgForms
      : ['pay', 'performance'].includes(page)
        ? Personal
        : ['policies', 'surveys', 'support'].includes(page)
          ? Community
          : ['leave', 'correction', 'overtime', 'approvals', 'progress', 'request'].includes(page)
            ? Applications
            : ['punch', 'attendance', 'schedule', 'balances'].includes(page)
              ? Attendance
              : Account
  return <View {...props} />
}
