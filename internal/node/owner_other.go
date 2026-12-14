//go:build !darwin && !linux

package node

func socketPID(int) int { return 0 }
