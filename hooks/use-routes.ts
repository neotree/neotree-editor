"use client"

import { usePathname } from "next/navigation"
import { v4 } from "uuid"

import { useAppContext } from "@/contexts/app"

export function useRoutes() {
  const pathname = usePathname()
  const { isDefaultUser, isSuperUser } = useAppContext()

  return [
    {
      label: "Scripts",
      href: "/",
      isActive: pathname.substring(0, 8) === "/script/",
      id: v4(),
      hidden: false,
    },
    {
      label: "Data keys Library",
      href: "/data-keys",
      isActive: pathname.substring(0, 10) === "/data-keys",
      id: v4(),
      hidden: false,
    },
    {
      label: "Drugs & Fluids Library",
      href: "/drugs-fluids-and-feeds",
      isActive: pathname.substring(0, 24) === "/drugs-fluids-and-feeds/",
      id: v4(),
      hidden: false,
    },
    {
      label: "Configuration",
      href: "/configuration",
      id: v4(),
      hidden: false,
    },
    {
      label: "App Updates",
      href: "/app-updates",
      isActive: pathname === "/app-updates" || pathname.startsWith("/app-updates/"),
      id: v4(),
      hidden: false,
    },
    {
      label: "Device Management",
      href: "/device-management",
      isActive: pathname === "/device-management" || pathname.startsWith("/device-management/"),
      id: v4(),
      hidden: false,
    },
    {
      label: "Hospitals",
      href: "/hospitals",
      id: v4(),
      hidden: false,
    },
    {
      label: "Reporting Configurations",
      href: "/reporting-configurations",
      id: v4(),
      hidden: isDefaultUser,
    },
    {
      label: "Calculation Templates",
      href: "/calculation-templates",
      id: v4(),
      hidden: isDefaultUser,
    },
    {
      label: "Users",
      href: "/users",
      id: v4(),
      hidden: isDefaultUser,
    },
    {
      label: "Changelogs",
      href: "/changelogs",
      isActive: pathname.substring(0, 11) === "/changelogs",
      id: v4(),
      hidden: false,
    },
    {
      label: "Settings",
      href: "/settings",
      isActive: pathname.substring(0, 9) === "/settings/",
      id: v4(),
      hidden: !isSuperUser,
    },
  ]
    .filter((route) => !route.hidden)
    .map((route) => ({
      ...route,
      isActive: route.isActive || pathname === route.href,
    }))
}
