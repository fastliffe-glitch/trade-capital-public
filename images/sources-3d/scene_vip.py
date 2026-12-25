floor()
def card(x,y,z,rz,ry,m,t,n,p,tm):
  bpy.ops.object.empty_add(location=(x,y,z));e=bpy.context.object;e.rotation_euler=(math.radians(-9),math.radians(ry),math.radians(rz))
  bpy.ops.mesh.primitive_cube_add(size=1);o=bpy.context.object;o.scale=(2.15,.045,3.4);bpy.ops.object.transform_apply(scale=True)
  # coins ronds
  import bmesh
  bm=bmesh.new();bm.from_mesh(o.data);ed=[q for q in bm.edges if abs(q.verts[0].co.x-q.verts[1].co.x)<1e-5 and abs(q.verts[0].co.z-q.verts[1].co.z)<1e-5];bmesh.ops.bevel(bm,geom=ed,offset=.2,segments=16,profile=.5,affect='EDGES');bm.to_mesh(o.data);bm.free()
  bev(add(o,m),.012,4);o.parent=e
  R=(math.pi/2,0,0)
  txt(t,.36,tm,(-.82,-.03,1.27),R,.008,'LEFT',e);txt(p,.17,tm,(-.82,-.03,-1.36),R,.006,'LEFT',e);txt(n,.62,tm,(-.84,-.03,-.86),R,.01,'LEFT',e)
card(-1.75,.75,1.95,14,-7,DARKT,'Trader','80 %','Plafond 2 %',STL)
card(0,.0,2.0,4,0,BLU,'VIP','90 %','Plafond 4 %',WHT)
card(1.85,-.75,1.95,-8,7,STL,'VIP Elite','90 %','Plafond 6 %',BLK)
area((-5,-7,8),(0,0,2),6,3,900,(.92,.96,1))
area((7,-1,4),(0,0,2),.8,7,700,BL)
area((-7,-2,3),(0,0,2),.6,6,500,BL)
area((0,6,5),(0,0,2),9,1.4,800,BL)
area((1,-9,5.5),(0,0,2),5,.7,260)
cam((-.6,-11,1.9),(.05,0,1.98),52 if W>H else 45,4)
