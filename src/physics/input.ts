import * as THREE from 'three';

// Единый формат ввода — его заполняют VR-контроллеры, клавиатура/мышь или тесты.
// hands[0] — левая рука, hands[1] — правая. Все векторы в мировых координатах.

export type Hand = ReturnType<typeof makeHand>;
export type Input = ReturnType<typeof makeInput>;
export type Head = Input[ 'head' ];

function makeHand() {

	return {
		connected: false,
		pos: new THREE.Vector3(), // где рука (откуда рисуем трос)
		aimOrigin: new THREE.Vector3(), // откуда целимся
		aim: new THREE.Vector3( 0, 0, - 1 ), // куда целимся (норм.)
		// скорость руки относительно тела (м/с, мировые оси): рывок «на себя», лазание
		vel: new THREE.Vector3(),
		trigger: 0,
		grip: 0,
		pull: 0, // ПК: имитация рывка троса на себя (м/с)
		thumbTouch: false, // палец лежит на кнопках/стике — для позы руки
		indexTouch: false, // палец лежит на курке
		triggerDown: false,
		triggerUp: false,
		gripDown: false,
		gripUp: false,
	};

}

export function makeInput() {

	return {
		head: {
			pos: new THREE.Vector3(),
			fwd: new THREE.Vector3( 0, 0, - 1 ),
			yaw: 0, // рад, 0 = смотрим на север (-z)
			pitch: 0, // рад, + вверх
		},
		hands: [ makeHand(), makeHand() ],
		move: new THREE.Vector2(), // левый стик: x вправо, y вперёд
		look: new THREE.Vector2(), // правый стик: x вправо, y вперёд
		sprint: false,
		turn: 0,
		a: false, b: false, x: false, y: false,
		aDown: false, bDown: false, xDown: false, yDown: false,
		l3: false, r3: false, l3Down: false, r3Down: false, // клик стиков
		menu: false, menuDown: false,
		bank: 0, // крен для планирования: + вправо
	};

}

const EDGE_KEYS = [ 'a', 'b', 'x', 'y', 'l3', 'r3', 'menu' ] as const;
type EdgeKey = typeof EDGE_KEYS[ number ];
export type EdgeState = { hands: { t: boolean; g: boolean }[] } & Record<EdgeKey, boolean>;

// Пересчёт фронтов нажатий. prev хранит прошлые значения.
export function updateEdges( input: Input, prev: EdgeState ) {

	for ( let i = 0; i < 2; i ++ ) {

		const h = input.hands[ i ];
		const p = prev.hands[ i ];
		const t = h.trigger > 0.5, g = h.grip > 0.5;
		h.triggerDown = t && ! p.t;
		h.triggerUp = ! t && p.t;
		h.gripDown = g && ! p.g;
		h.gripUp = ! g && p.g;
		p.t = t; p.g = g;

	}

	for ( const k of EDGE_KEYS ) {

		input[ ( k + 'Down' ) as `${EdgeKey}Down` ] = input[ k ] && ! prev[ k ];
		prev[ k ] = input[ k ];

	}

}

export function makeEdgeState() {

	const s = { hands: [ { t: false, g: false }, { t: false, g: false } ] } as EdgeState;
	for ( const k of EDGE_KEYS ) s[ k ] = false;
	return s;

}

export function setHeadFromYawPitch( head: Head, yaw: number, pitch: number ) {

	head.yaw = yaw;
	head.pitch = pitch;
	head.fwd.set( - Math.sin( yaw ) * Math.cos( pitch ), Math.sin( pitch ), - Math.cos( yaw ) * Math.cos( pitch ) );

}
