//go:build !darwin && !linux && !windows

package node

func socketPID(int) int { return 0 }
