def ring(loc,rot,m,R=1.25,r=.3):
  bpy.ops.mesh.primitive_torus_add(major_radius=R,minor_radius=r,major_segments=200,minor_segments=64,location=loc,rotation=rot);o=bpy.context.object;add(o,m)
  for p in o.data.polygons:p.use_smooth=True
ring((-.72,0,0),(math.radians(72),0,math.radians(20)),STL)
ring((.72,0,.05),(math.radians(20),math.radians(38),0),mat('fb',(.45,.68,1),.12,0,1,.5))
area((-4,-6,6),(0,0,0),5,3,600,(.92,.96,1));area((6,-1,2),(0,0,0),.7,6,600,BL);area((-6,1,-2),(0,0,0),.7,5,300,BL);area((0,5,4),(0,0,0),7,1.2,600,BL);area((0,-6,-4),(0,0,0),5,1,120,BL)
cam((0,-9,.6),(0,0,0),62,None)
