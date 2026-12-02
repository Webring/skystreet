import type * as THREE from 'three';

// Где у игрока пояс: считаем от головы (в VR тело не отслеживается).
// Одна формула и для физики (кобура крюкомёта), и для картинки (пояс, лебёдки Разведчика).
export const BELT = {
	drop: 0.68, // ниже глаз
	back: 0.06, // чуть сзади
	holster: [ 0.19, 0, 0.04 ] as [ number, number, number ], // крюкомёт на правом бедре: x вправо, y вверх, z вперёд
	launcher: 0.21, // лебёдки Разведчика на бёдрах
};

// Точка на поясе: lx вправо, ly вверх, lz вперёд (м) относительно центра пояса
export function beltPoint( head: THREE.Vector3, yaw: number, lx: number, ly: number, lz: number, out: THREE.Vector3 ) {

	const fx = - Math.sin( yaw ), fz = - Math.cos( yaw ), rx = Math.cos( yaw ), rz = - Math.sin( yaw );
	return out.set(
		head.x - fx * BELT.back + rx * lx + fx * lz,
		head.y - BELT.drop + ly,
		head.z - fz * BELT.back + rz * lx + fz * lz,
	);

}
