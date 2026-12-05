---
layout: home
title: Keelson
titleTemplate: Documentation

hero:
  name: Keelson
  text: Deploy apps to your own servers, with the safety nets of a platform
  tagline: One command installs the dashboard, one click makes your machine a server, and a deployment that goes bad rolls back by itself. Pre-1.0 software with one maintainer.
  image:
    light: /brand/keelson-mark-light.svg
    dark: /brand/keelson-mark-dark.svg
    alt: The Keelson mark
  actions:
    - theme: brand
      text: 1. Install
      link: /getting-started#_1-install-the-dashboard
    - theme: alt
      text: 2. Add a server
      link: /getting-started#_3-add-a-server
    - theme: alt
      text: 3. Deploy
      link: /getting-started#_4-a-first-project-from-an-image

features:
  - title: One click to a first server
    details: The machine that runs the dashboard becomes a server with one click. Others join with one command, no open port needed, and every update afterwards is one click.
    link: /reference/servers
    linkText: Installing and connecting servers
  - title: Projects described in files
    details: A project is a YAML file the agent checks and applies without a restart. JSON Schemas and complete examples are provided for your editor.
    link: /reference/configuration
    linkText: Configuration
  - title: Deployments you can undo
    details: Health checks, a soak period, metric gates and manual approval before a version serves. A deployment that fails is rolled back.
    link: /reference/deployments
    linkText: Deployments
  - title: Your data stays with you
    details: Secrets are write-only, database backups are encrypted, and the dashboard runs on a machine you choose.
    link: /hosting
    linkText: Hosting the dashboard
---
