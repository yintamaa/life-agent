//go:build !darwin

package pairlink

func privateLegacyPath(string, bool) bool { return false }
