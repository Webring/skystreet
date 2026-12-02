// Мод «Похищение участка НЛО»: прилетает гигантская тарелка, включает луч,
// вырезает кусок земли со зданиями и деревьями и уносит в небо, оставляя кратер.

export function activate( api ) {

	const THREE = api.THREE;
	let state = null;

	function disposeState() {

		if ( ! state ) return;
		const s = state;
		state = null;

		if ( s.audioStop ) {

			try { s.audioStop(); } catch { /* игнор */ }

		}

		for ( const g of s.geometries ) g.dispose();
		for ( const m of s.materials ) m.dispose();
		for ( const inst of s.instanced ) inst.dispose();
		s.root.traverse( ( o ) => {

			if ( o.isInstancedMesh && ! s.instanced.includes( o ) ) o.dispose();

		} );
		if ( s.removedBuildingsMesh ) {

			s.removedBuildingsMesh.traverse( ( o ) => {

				if ( o.geometry ) o.geometry.dispose();

			} );

		}

		s.root.parent?.remove( s.root );

	}

	function buildUfo( r, geometries, materials ) {

		const g = new THREE.Group();

		const hullPts = [
			new THREE.Vector2( 0, - 0.14 * r ),
			new THREE.Vector2( 0.34 * r, - 0.14 * r ),
			new THREE.Vector2( 0.76 * r, - 0.055 * r ),
			new THREE.Vector2( 1.0 * r, 0 ),
			new THREE.Vector2( 0.88 * r, 0.055 * r ),
			new THREE.Vector2( 0.45 * r, 0.125 * r ),
			new THREE.Vector2( 0, 0.125 * r ),
		];
		const hullGeo = new THREE.LatheGeometry( hullPts, 48 );
		const hullMat = new THREE.MeshLambertMaterial( { color: 0x7d8898, emissive: 0x101822 } );
		geometries.push( hullGeo );
		materials.push( hullMat );
		g.add( new THREE.Mesh( hullGeo, hullMat ) );

		const domeGeo = new THREE.SphereGeometry( 0.34 * r, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.55 );
		domeGeo.scale( 1, 0.62, 1 );
		domeGeo.translate( 0, 0.08 * r, 0 );
		const domeMat = new THREE.MeshLambertMaterial( { color: 0xa6dcff, emissive: 0x1d4760, transparent: true, opacity: 0.9 } );
		geometries.push( domeGeo );
		materials.push( domeMat );
		g.add( new THREE.Mesh( domeGeo, domeMat ) );

		const lightGeo = new THREE.SphereGeometry( Math.max( 1.8, r * 0.032 ), 10, 8 );
		const lightMat = new THREE.MeshBasicMaterial( { color: 0x7ffff0 } );
		geometries.push( lightGeo );
		materials.push( lightMat );
		const lights = 16;
		for ( let i = 0; i < lights; i ++ ) {

			const a = ( i / lights ) * Math.PI * 2;
			const m = new THREE.Mesh( lightGeo, lightMat );
			m.position.set( Math.cos( a ) * r * 0.92, 0.015 * r, Math.sin( a ) * r * 0.92 );
			g.add( m );

		}

		const ringGeo = new THREE.TorusGeometry( r * 0.32, Math.max( 1.2, r * 0.026 ), 10, 48 );
		ringGeo.rotateX( Math.PI / 2 );
		ringGeo.translate( 0, - 0.14 * r, 0 );
		const ringMat = new THREE.MeshBasicMaterial( { color: 0x7ffff0 } );
		geometries.push( ringGeo );
		materials.push( ringMat );
		g.add( new THREE.Mesh( ringGeo, ringMat ) );

		return g;

	}

	function buildBeam( saucerR, R, beamH, geometries, materials ) {

		const g = new THREE.Group();

		const outerGeo = new THREE.CylinderGeometry( saucerR * 0.33, R * 1.03, beamH, 48, 1, true );
		const outerMat = new THREE.MeshBasicMaterial( {
			color: 0x7ffff0, transparent: true, opacity: 0, side: THREE.DoubleSide,
			depthWrite: false, blending: THREE.AdditiveBlending,
		} );
		const outer = new THREE.Mesh( outerGeo, outerMat );
		outer.position.y = beamH / 2;
		geometries.push( outerGeo );
		materials.push( outerMat );
		g.add( outer );

		const coreGeo = new THREE.CylinderGeometry( saucerR * 0.12, R * 0.35, beamH, 32, 1, true );
		const coreMat = new THREE.MeshBasicMaterial( {
			color: 0xeaffff, transparent: true, opacity: 0, side: THREE.DoubleSide,
			depthWrite: false, blending: THREE.AdditiveBlending,
		} );
		const core = new THREE.Mesh( coreGeo, coreMat );
		core.position.y = beamH / 2;
		geometries.push( coreGeo );
		materials.push( coreMat );
		g.add( core );

		const ringGeo = new THREE.TorusGeometry( 1, 0.018, 8, 48 );
		ringGeo.rotateX( Math.PI / 2 );
		const ringMat = new THREE.MeshBasicMaterial( {
			color: 0xc8ffff, transparent: true, opacity: 0,
			depthWrite: false, blending: THREE.AdditiveBlending,
		} );
		geometries.push( ringGeo );
		materials.push( ringMat );
		const rings = [];
		for ( let i = 0; i < 5; i ++ ) {

			const mesh = new THREE.Mesh( ringGeo, ringMat );
			g.add( mesh );
			rings.push( { mesh, phase: i / 5 } );

		}

		return { group: g, outerMat, coreMat, ringMat, rings };

	}

	function buildChunk( R, depth, removedB, removedT, cx, baseY, cz, geometries, materials, instanced, world ) {

		const chunk = new THREE.Group();
		chunk.position.set( cx, baseY, cz );

		const SEG = 72;
		const cols = SEG + 1;
		const terrainY = ( x, z ) => world.baseHeightAt( cx + x, cz + z ) - baseY;

		function buildPolarSurface( rings, yFn, flipWinding ) {

			const pos = new Float32Array( rings.length * cols * 3 );
			const indices = [];
			for ( let rIdx = 0; rIdx < rings.length; rIdx ++ ) {

				const ring = rings[ rIdx ];
				for ( let aIdx = 0; aIdx <= SEG; aIdx ++ ) {

					const ang = ( aIdx / SEG ) * Math.PI * 2;
					const x = Math.cos( ang ) * ring.r;
					const z = Math.sin( ang ) * ring.r;
					const idx = rIdx * cols + aIdx;
					pos[ idx * 3 ] = x;
					pos[ idx * 3 + 1 ] = yFn( x, z, ring, rIdx );
					pos[ idx * 3 + 2 ] = z;

				}

			}

			for ( let rIdx = 0; rIdx < rings.length - 1; rIdx ++ ) {

				for ( let aIdx = 0; aIdx < SEG; aIdx ++ ) {

					const a = rIdx * cols + aIdx;
					const b = a + 1;
					const c = ( rIdx + 1 ) * cols + aIdx;
					const d = c + 1;
					if ( flipWinding ) indices.push( a, c, b, b, c, d );
					else indices.push( a, b, c, b, d, c );

				}

			}

			const geo = new THREE.BufferGeometry();
			geo.setAttribute( 'position', new THREE.BufferAttribute( pos, 3 ) );
			geo.setIndex( indices );
			geo.computeVertexNormals();
			geo.computeBoundingSphere();
			return geo;

		}

		// Верхний зелёный диск и тёмная кромка по периметру, повторяющие рельеф под участком
		const capRings = [];
		const CAP_STEPS = 10;
		for ( let i = 0; i <= CAP_STEPS; i ++ ) capRings.push( { r: ( i / CAP_STEPS ) * R } );
		const capGeo = buildPolarSurface( capRings, ( x, z ) => terrainY( x, z ) + 0.04, false );
		const capMat = new THREE.MeshLambertMaterial( { color: 0x4a6350 } );
		const cap = new THREE.Mesh( capGeo, capMat );
		geometries.push( capGeo );
		materials.push( capMat );
		chunk.add( cap );

		const rimRings = [ { r: R * 0.96 }, { r: R } ];
		const rimGeo = buildPolarSurface( rimRings, ( x, z ) => terrainY( x, z ) + 0.08, false );
		const rimMat = new THREE.MeshLambertMaterial( { color: 0x242a26 } );
		const rim = new THREE.Mesh( rimGeo, rimMat );
		geometries.push( rimGeo );
		materials.push( rimMat );
		chunk.add( rim );

		// Толстая закруглённая земляная чаша снизу: верхний край стыкуется с кромкой рельефа
		const bowlH = depth * 0.85;
		const bowlRings = [
			{ r: R, f: 1.0, dy: 0.04 },
			{ r: R * 0.97, f: 0.97, dy: - bowlH * 0.22 },
			{ r: R * 0.85, f: 0.85, dy: - bowlH * 0.52 },
			{ r: R * 0.62, f: 0.62, dy: - bowlH * 0.78 },
			{ r: R * 0.32, f: 0.32, dy: - bowlH * 0.94 },
			{ r: 0, f: 0.0, dy: - bowlH },
		];
		const bowlGeo = buildPolarSurface(
			bowlRings,
			( x, z, ring ) => {

				const th = terrainY( x, z );
				if ( ring.f >= 1 ) return th + ring.dy;
				return Math.min( th + 0.04, th * ring.f + ring.dy );

			},
			true,
		);
		const pos = bowlGeo.attributes.position;
		const col = new Float32Array( pos.count * 3 );
		const cTop = new THREE.Color( 0x6e4e37 );
		const cMid = new THREE.Color( 0x573c29 );
		const cBot = new THREE.Color( 0x3d291b );
		const tmp = new THREE.Color();
		for ( let rIdx = 0; rIdx < bowlRings.length; rIdx ++ ) {

			const dy = bowlRings[ rIdx ].dy;
			const k = THREE.MathUtils.clamp( - dy / Math.max( bowlH, 1 ), 0, 1 );
			if ( k < 0.5 ) tmp.copy( cTop ).lerp( cMid, k * 2 );
			else tmp.copy( cMid ).lerp( cBot, ( k - 0.5 ) * 2 );
			const band = 0.92 + 0.08 * Math.sin( dy * 0.35 );
			for ( let aIdx = 0; aIdx <= SEG; aIdx ++ ) {

				const i = rIdx * cols + aIdx;
				col[ i * 3 ] = tmp.r * band;
				col[ i * 3 + 1 ] = tmp.g * band;
				col[ i * 3 + 2 ] = tmp.b * band;

			}

		}

		bowlGeo.setAttribute( 'color', new THREE.BufferAttribute( col, 3 ) );
		const bowlMat = new THREE.MeshLambertMaterial( { vertexColors: true, side: THREE.DoubleSide } );
		geometries.push( bowlGeo );
		materials.push( bowlMat );
		chunk.add( new THREE.Mesh( bowlGeo, bowlMat ) );

		// Светящееся кольцо захвата вокруг края вырезанного куска
		const gripGeo = new THREE.TorusGeometry( R * 1.01, Math.max( 1.4, R * 0.012 ), 10, 64 );
		gripGeo.rotateX( Math.PI / 2 );
		const gripMat = new THREE.MeshBasicMaterial( {
			color: 0x7ffff0, transparent: true, opacity: 0.65,
			depthWrite: false, blending: THREE.AdditiveBlending,
		} );
		const grip = new THREE.Mesh( gripGeo, gripMat );
		grip.position.y = - 1.5;
		geometries.push( gripGeo );
		materials.push( gripMat );
		chunk.add( grip );

		// Срезанные здания ставим точно на диск (без сдвига координат относительно мира)
		if ( removedB.count > 0 ) {

			removedB.mesh.position.set( - cx, - baseY, - cz );
			chunk.add( removedB.mesh );

		}

		// Упрощённые кроны и стволы поднятых деревьев одним InstancedMesh
		if ( removedT.count > 0 ) {

			const trunk = new THREE.CylinderGeometry( 0.14, 0.22, 3.2, 5, 1 );
			trunk.translate( 0, 1.6, 0 );
			const crown = new THREE.IcosahedronGeometry( 2.4, 0 );
			crown.scale( 1, 1.55, 1 );
			crown.translate( 0, 5.6, 0 );

			const tGeo = trunk.toNonIndexed();
			const cGeo = crown.toNonIndexed();
			trunk.dispose();
			crown.dispose();

			const tCount = tGeo.attributes.position.count;
			const cCount = cGeo.attributes.position.count;
			const mergedPos = new Float32Array( ( tCount + cCount ) * 3 );
			const mergedNorm = new Float32Array( ( tCount + cCount ) * 3 );
			const mergedCol = new Float32Array( ( tCount + cCount ) * 3 );

			mergedPos.set( tGeo.attributes.position.array, 0 );
			mergedPos.set( cGeo.attributes.position.array, tCount * 3 );
			mergedNorm.set( tGeo.attributes.normal.array, 0 );
			mergedNorm.set( cGeo.attributes.normal.array, tCount * 3 );
			tGeo.dispose();
			cGeo.dispose();

			const tc = new THREE.Color( 0x8a7f72 );
			const cc = new THREE.Color( 0x4f7a35 );
			for ( let i = 0; i < tCount; i ++ ) {

				mergedCol[ i * 3 ] = tc.r; mergedCol[ i * 3 + 1 ] = tc.g; mergedCol[ i * 3 + 2 ] = tc.b;

			}

			for ( let i = tCount; i < tCount + cCount; i ++ ) {

				mergedCol[ i * 3 ] = cc.r; mergedCol[ i * 3 + 1 ] = cc.g; mergedCol[ i * 3 + 2 ] = cc.b;

			}

			const treeGeo = new THREE.BufferGeometry();
			treeGeo.setAttribute( 'position', new THREE.BufferAttribute( mergedPos, 3 ) );
			treeGeo.setAttribute( 'normal', new THREE.BufferAttribute( mergedNorm, 3 ) );
			treeGeo.setAttribute( 'color', new THREE.BufferAttribute( mergedCol, 3 ) );
			const treeMat = new THREE.MeshLambertMaterial( { vertexColors: true } );
			geometries.push( treeGeo );
			materials.push( treeMat );

			const inst = new THREE.InstancedMesh( treeGeo, treeMat, removedT.items.length );
			instanced.push( inst );
			const m = new THREE.Matrix4();
			const q = new THREE.Quaternion();
			const p = new THREE.Vector3();
			const sc = new THREE.Vector3();
			const up = new THREE.Vector3( 0, 1, 0 );
			for ( let i = 0; i < removedT.items.length; i ++ ) {

				const it = removedT.items[ i ];
				p.set( it.x - cx, it.y - baseY, it.z - cz );
				q.setFromAxisAngle( up, it.yaw );
				sc.set( it.sx, it.scale, it.sz );
				m.compose( p, q, sc );
				inst.setMatrixAt( i, m );

			}

			chunk.add( inst );

		}

		return { group: chunk, gripMat };

	}

	function startSound() {

		const ctx = api.audio?.ctx;
		const bus = api.audio?.sfxBus;
		if ( ! ctx || ! bus ) return null;

		const now = ctx.currentTime;
		const gain = ctx.createGain();
		gain.gain.setValueAtTime( 0.001, now );
		gain.gain.exponentialRampToValueAtTime( 0.18, now + 1.8 );
		gain.connect( bus );

		const osc1 = ctx.createOscillator();
		osc1.type = 'sine';
		osc1.frequency.setValueAtTime( 56, now );

		const osc2 = ctx.createOscillator();
		osc2.type = 'triangle';
		osc2.frequency.setValueAtTime( 84, now );

		const lfo = ctx.createOscillator();
		lfo.frequency.value = 4.2;
		const lfoGain = ctx.createGain();
		lfoGain.gain.value = 0.04;
		lfo.connect( lfoGain ).connect( gain.gain );

		osc1.connect( gain );
		osc2.connect( gain );
		osc1.start( now );
		osc2.start( now );
		lfo.start( now );

		return {
			setLift( lifting ) {

				const t = ctx.currentTime;
				osc1.frequency.setTargetAtTime( lifting ? 46 : 56, t, 0.25 );
				osc2.frequency.setTargetAtTime( lifting ? 92 : 84, t, 0.25 );
				gain.gain.setTargetAtTime( lifting ? 0.24 : 0.16, t, 0.2 );

			},
			stop() {

				try {

					const t = ctx.currentTime;
					gain.gain.setTargetAtTime( 0.0001, t, 0.08 );
					osc1.stop( t + 0.25 );
					osc2.stop( t + 0.25 );
					lfo.stop( t + 0.25 );

				} catch { /* игнор */ }

			},
		};

	}

	function spawnAbduction() {

		const world = api.world;
		if ( ! world ) return;
		if ( state ) {

			api.ui.showBanner( 'НЛО уже работает', 'Дождись завершения похищения', 2 );
			return;

		}

		const bounds = world.bounds;
		let R = 200;
		if ( bounds ) {

			const mapSize = Math.min( bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ );
			if ( mapSize < 900 ) R = Math.max( 60, Math.round( mapSize * 0.22 ) );

		}

		const look = api.player.lookDirection( new THREE.Vector3() );
		let fx = look.x, fz = look.z;
		const fl = Math.hypot( fx, fz );
		if ( fl > 1e-3 ) { fx /= fl; fz /= fl; }
		else { fx = 0; fz = - 1; }

		const pos = api.player.position;
		let cx = pos.x + fx * ( R + 30 );
		let cz = pos.z + fz * ( R + 30 );
		if ( bounds ) {

			const pad = R + 15;
			if ( bounds.maxX - bounds.minX > pad * 2 ) cx = THREE.MathUtils.clamp( cx, bounds.minX + pad, bounds.maxX - pad );
			else cx = ( bounds.minX + bounds.maxX ) * 0.5;
			if ( bounds.maxZ - bounds.minZ > pad * 2 ) cz = THREE.MathUtils.clamp( cz, bounds.minZ + pad, bounds.maxZ - pad );
			else cz = ( bounds.minZ + bounds.maxZ ) * 0.5;

		}

		const depth = Math.round( R * 0.45 );
		const baseY = world.baseHeightAt( cx, cz );
		const hoverY = baseY + Math.max( 280, R * 1.9 );
		const saucerR = R * 0.65;
		const beamH = hoverY - baseY;

		const geometries = [];
		const materials = [];
		const root = new THREE.Group();
		root.name = 'ufo-abduction';
		world.group.add( root );

		const startPos = new THREE.Vector3( cx + R * 2.8, hoverY + 340, cz - R * 3.2 );
		const hoverPos = new THREE.Vector3( cx, hoverY, cz );
		const ufo = buildUfo( saucerR, geometries, materials );
		ufo.position.copy( startPos );
		root.add( ufo );

		const beam = buildBeam( saucerR, R, beamH, geometries, materials );
		beam.group.position.set( cx, baseY, cz );
		beam.group.visible = false;
		root.add( beam.group );

		const sound = startSound();
		api.ui.showBanner( 'Приближается НЛО!', 'Держись — сейчас начнётся похищение', 2.4 );

		state = {
			t: 0,
			cutDone: false,
			bannerDone: false,
			cx, cz, R, depth, baseY, hoverY, saucerR, beamH,
			startPos, hoverPos,
			root, ufo, beam,
			chunk: null,
			removedBuildingsMesh: null,
			removedCount: 0,
			geometries, materials,
			instanced: [],
			audioStop: sound ? () => sound.stop() : null,
			sound,
		};

	}

	api.addAction( {
		id: 'spawn-ufo',
		label: 'Вызвать НЛО',
		icon: 'public',
		key: 'KeyU',
		run: spawnAbduction,
	} );

	api.onUpdate( ( dt ) => {

		if ( ! state ) return;
		const s = state;
		const world = api.world;
		if ( ! world ) {

			disposeState();
			return;

		}

		s.t += dt;
		const t = s.t;
		s.ufo.rotation.y += dt * 0.7;

		// Фаза 1: прилёт тарелки (0 .. 2.2 с)
		if ( t < 2.2 ) {

			const k = t / 2.2;
			const ease = 1 - Math.pow( 1 - k, 3 );
			s.ufo.position.lerpVectors( s.startPos, s.hoverPos, ease );
			return;

		}

		s.ufo.position.copy( s.hoverPos );

		// Фаза 2: включение тягового луча (2.2 .. 3.7 с)
		if ( t >= 2.2 && t < 11.4 ) {

			s.beam.group.visible = true;
			const lockK = THREE.MathUtils.clamp( ( t - 2.2 ) / 1.5, 0, 1 );
			const fadeK = t > 11.2 ? THREE.MathUtils.clamp( 1 - ( t - 11.2 ) / 0.4, 0, 1 ) : 1;
			const power = lockK * fadeK;
			s.beam.outerMat.opacity = 0.22 * power;
			s.beam.coreMat.opacity = 0.45 * power;
			s.beam.ringMat.opacity = 0.72 * power;

			for ( const r of s.beam.rings ) {

				const u = ( ( t - 2.2 ) * 0.55 + r.phase ) % 1;
				r.mesh.position.y = 2 + u * ( s.beamH - 16 );
				const rad = THREE.MathUtils.lerp( s.R * 0.98, s.saucerR * 0.30, u );
				r.mesh.scale.set( rad, 1, rad );

			}

		} else {

			s.beam.group.visible = false;

		}

		// На 3.7 с вырезаем участок, деревья, здания и создаём кратер
		if ( t >= 3.7 && ! s.cutDone ) {

			s.cutDone = true;
			const removedB = world.removeBuildingsInRadius( s.cx, s.cz, s.R );
			const removedT = world.removeTreesInRadius( s.cx, s.cz, s.R );
			world.carveCrater( { x: s.cx, z: s.cz, radius: s.R, depth: s.depth } );
			s.removedCount = removedB.count;
			s.removedBuildingsMesh = removedB.mesh;
			s.chunk = buildChunk( s.R, s.depth, removedB, removedT, s.cx, s.baseY, s.cz, s.geometries, s.materials, s.instanced, world );
			s.root.add( s.chunk.group );
			s.sound?.setLift( true );
			api.audio?.burst?.( { freq: 140, dur: 1.0, gain: 0.55, type: 'lowpass' } );
			api.audio?.burst?.( { freq: 720, dur: 0.65, gain: 0.3, type: 'bandpass' } );

		}

		// Фаза 3: подъём вырезанного участка в тарелку (3.7 .. 11.2 с)
		if ( t >= 3.7 && t < 11.2 && s.chunk ) {

			const p = ( t - 3.7 ) / 7.5;
			const smooth = p * p * ( 3 - 2 * p );
			const liftEase = smooth * 0.55 + p * p * 0.45;
			const y = THREE.MathUtils.lerp( s.baseY, s.hoverY - 12, liftEase );
			s.chunk.group.position.set(
				s.cx + Math.sin( t * 2.1 ) * 1.4 * ( 1 - p ),
				y,
				s.cz + Math.cos( t * 1.7 ) * 1.4 * ( 1 - p ),
			);
			s.chunk.group.rotation.y += dt * 0.12;
			if ( p > 0.85 ) {

				const sc = Math.max( 0.02, 1 - ( p - 0.85 ) / 0.15 );
				s.chunk.group.scale.setScalar( sc );
				s.chunk.gripMat.opacity = 0.65 * sc;

			}

			// Лёгкая тяга вверх, если игрок попал под луч
			const pp = api.player.position;
			if ( Math.hypot( pp.x - s.cx, pp.z - s.cz ) < s.R * 0.85 && pp.y < s.hoverY - 20 ) {

				api.player.applyImpulse( new THREE.Vector3( 0, 14 * dt, 0 ) );

			}

		}

		// Фаза 4: кусок исчез, баннер и отлёт НЛО (11.2 .. 12.6 с)
		if ( t >= 11.2 ) {

			if ( s.chunk ) {

				s.root.remove( s.chunk.group );
				s.chunk = null;

			}

			if ( ! s.bannerDone ) {

				s.bannerDone = true;
				api.ui.showBanner( 'ПОХИЩЕНО!', `Унесён участок ${Math.round( s.R * 2 )}×${Math.round( s.R * 2 )} м · Зданий: ${s.removedCount}`, 6 );
				s.sound?.stop();

			}

			const away = t - 11.2;
			s.ufo.position.y = s.hoverY + away * away * 950;
			const sc = Math.max( 0.01, 1 - away / 1.4 );
			s.ufo.scale.setScalar( sc );

		}

		if ( t >= 12.6 ) disposeState();

	} );

	api.onWorldUnload( disposeState );
	api.onDispose( disposeState );

}
