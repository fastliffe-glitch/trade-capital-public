# Images 3D du site. Demande Python 3.13, « pip install bpy==5.3.0 » et la police Poppins-SemiBold.ttf (Google Fonts) dans ce dossier.
# Usage : python rendu.py hero 2200 1240 56 /chemin/absolu/hero.png   (scènes : hero, podium, vip, lien), puis convertir en webp.
import bpy,sys,math,os
D=os.path.dirname(os.path.abspath(__file__))
from mathutils import Vector as V
name,W,H,S,out=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]),int(sys.argv[4]),sys.argv[5]
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene;C=bpy.context.collection
sc.render.engine='CYCLES';cy=sc.cycles;cy.device='CPU';cy.samples=S;cy.use_denoising=True;cy.use_adaptive_sampling=True;cy.adaptive_threshold=.03;cy.max_bounces=9;cy.transmission_bounces=8;cy.caustics_reflective=False;cy.caustics_refractive=False;cy.sample_clamp_indirect=4
sc.render.resolution_x=W;sc.render.resolution_y=H;sc.render.filepath=out;sc.render.image_settings.file_format='PNG'
sc.view_settings.view_transform='AgX'
try:sc.view_settings.look='AgX - Medium High Contrast'
except Exception as e:print(e)
w=bpy.data.worlds.new('w');sc.world=w;w.use_nodes=True;w.node_tree.nodes['Background'].inputs[0].default_value=(.003,.0034,.0042,1)
def mat(n,col,rough=.3,metal=0,trans=0,coat=0,em=None,es=0,ior=1.45):
  m=bpy.data.materials.new(n);m.use_nodes=True;b=m.node_tree.nodes['Principled BSDF'];i=b.inputs
  i['Base Color'].default_value=(*col,1);i['Roughness'].default_value=rough;i['Metallic'].default_value=metal;i['Transmission Weight'].default_value=trans;i['Coat Weight'].default_value=coat;i['Coat Roughness'].default_value=.06;i['IOR'].default_value=ior
  if em:i['Emission Color'].default_value=(*em,1);i['Emission Strength'].default_value=es
  return m
BLK=mat('blk',(.010,.011,.013),.28,.0,0,1);GUN=mat('gun',(.10,.105,.115),.27,1);STL=mat('stl',(.78,.8,.83),.22,1);ICE=mat('ice',(.62,.80,1),.16,0,1);WHT=mat('wht',(.86,.89,.93),.32,0,0,.6);BLU=mat('blu',(.16,.36,.72),.24,1);FLO=mat('flo',(.007,.008,.0095),.24,0,0,.4);GLO=mat('glo',(.8,.9,1),.3,0,0,0,(.55,.77,1),5);DARKT=mat('dk',(.012,.013,.016),.35,.6)
def add(o,m):
  o.data.materials.append(m);return o
def bev(o,r,seg=6):
  b=o.modifiers.new('b','BEVEL');b.width=r;b.segments=seg;b.limit_method='ANGLE'
  for p in o.data.polygons:p.use_smooth=True
  return o
def box(x,y,z,a,b,c,m,r=.05):
  bpy.ops.mesh.primitive_cube_add(size=1,location=(x,y,z));o=bpy.context.object;o.scale=(a,b,c);bpy.ops.object.transform_apply(location=False,rotation=False);return bev(add(o,m),r)
def cyl(x,y,z,r,h,m,bv=.02,rot=(0,0,0),v=128):
  bpy.ops.mesh.primitive_cylinder_add(radius=r,depth=h,vertices=v,location=(x,y,z),rotation=rot);return bev(add(bpy.context.object,m),bv)
def area(loc,to,sx,sy,e,col=(1,1,1),spread=180):
  l=bpy.data.lights.new('a','AREA');l.shape='RECTANGLE';l.size=sx;l.size_y=sy;l.energy=e;l.color=col;l.spread=math.radians(spread);o=bpy.data.objects.new('a',l);C.objects.link(o);o.location=loc;o.rotation_euler=(V(to)-V(loc)).to_track_quat('-Z','Y').to_euler();return o
def cam(loc,to,lens,f=None,fd=None,sx=0,sy=0):
  c=bpy.data.cameras.new('c');c.lens=lens;c.shift_x=sx;c.shift_y=sy;o=bpy.data.objects.new('c',c);C.objects.link(o);o.location=loc;o.rotation_euler=(V(to)-V(loc)).to_track_quat('-Z','Y').to_euler();sc.camera=o
  if f:c.dof.use_dof=True;c.dof.aperture_fstop=f;c.dof.focus_distance=fd or (V(to)-V(loc)).length
font=bpy.data.fonts.load(os.path.join(D,'Poppins-SemiBold.ttf'))
def txt(t,size,m,loc,rot=(0,0,0),ex=.02,al='CENTER',parent=None):
  c=bpy.data.curves.new('t','FONT');c.body=t;c.font=font;c.size=size;c.extrude=ex;c.bevel_depth=min(.008,size*.02);c.align_x=al;c.align_y='CENTER';o=bpy.data.objects.new('t',c);C.objects.link(o);c.materials.append(m);o.location=loc;o.rotation_euler=rot
  if parent:o.parent=parent
  return o
def floor():
  bpy.ops.mesh.primitive_plane_add(size=80);add(bpy.context.object,FLO)
BL=(.55,.75,1)
exec(open(os.path.join(D,'scene_'+name+'.py')).read())
bpy.ops.render.render(write_still=True)
