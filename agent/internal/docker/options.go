package docker

// hostOptions adds to the HostConfig of a container the options a spec sets beyond the common ones: only what is set is
// sent, so a spec without any produces the request it always did.
func hostOptions(host map[string]any, s ContainerSpec) {
	if len(s.CapAdd) > 0 {
		host["CapAdd"] = s.CapAdd
	}
	if len(s.CapDrop) > 0 {
		host["CapDrop"] = s.CapDrop
	}
	if len(s.Devices) > 0 {
		devices := make([]map[string]string, len(s.Devices))
		for i, d := range s.Devices {
			perms := d.CgroupPermissions
			if perms == "" {
				perms = "rwm"
			}
			inside := d.PathInContainer
			if inside == "" {
				inside = d.PathOnHost
			}
			devices[i] = map[string]string{"PathOnHost": d.PathOnHost, "PathInContainer": inside, "CgroupPermissions": perms}
		}
		host["Devices"] = devices
	}
	if len(s.ExtraHosts) > 0 {
		host["ExtraHosts"] = s.ExtraHosts
	}
	if len(s.DNS) > 0 {
		host["Dns"] = s.DNS
	}
	if len(s.Sysctls) > 0 {
		host["Sysctls"] = s.Sysctls
	}
	if s.Init {
		host["Init"] = true
	}
	if s.ShmSize > 0 {
		host["ShmSize"] = s.ShmSize
	}
	if len(s.Ulimits) > 0 {
		limits := make([]map[string]any, len(s.Ulimits))
		for i, u := range s.Ulimits {
			limits[i] = map[string]any{"Name": u.Name, "Soft": u.Soft, "Hard": u.Hard}
		}
		host["Ulimits"] = limits
	}
	if len(s.Tmpfs) > 0 {
		host["Tmpfs"] = s.Tmpfs
	}
	if s.ReadOnly {
		host["ReadonlyRootfs"] = true
	}
	if s.Privileged {
		host["Privileged"] = true
	}
	if s.PidMode != "" {
		host["PidMode"] = s.PidMode
	}
	if s.IpcMode != "" {
		host["IpcMode"] = s.IpcMode
	}
}
