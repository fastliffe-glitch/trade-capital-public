floor()
P=[(0,1.55,WHT,STL,'1'),(-1.75,1.05,BLK,GUN,'2'),(1.75,.7,BLK,GUN,'3')]
for x,h,m,k,n in P:
  box(x,0,h/2,1.6,1.6,h,m,.09)
  z=h+.62
  c=cyl(x,-.05,z,.56,.13,BLU if n=='1' else (STL if n=='2' else mat('br',(.30,.33,.38),.3,1)),.03,(math.pi/2,0,math.radians(-14 if x<0 else 12 if x>0 else -8)))
  a=c.rotation_euler.z;d=V((math.sin(a),-math.cos(a),0))
  bpy.ops.mesh.primitive_torus_add(major_radius=.47,minor_radius=.018,major_segments=128,location=V((x,-.05,z))+d*.066,rotation=(math.pi/2,0,a));add(bpy.context.object,STL)
  for p in bpy.context.object.data.polygons:p.use_smooth=True
  txt(n,.66,WHT if n!='2' else BLK,V((x,-.05,z-.02))+d*.075,(math.pi/2,0,a),.02)
area((-4,-7,7),(0,0,1),5,3,800,(.92,.96,1))
area((7,1,4),(0,0,1),.6,7,900,BL)
area((0,5,4),(0,0,1),9,1.4,700,BL)
cam((-.9,-9.5,1.9),(0,0,1.22),50 if W>H else 40,4)
